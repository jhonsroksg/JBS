-- P03–P05. Desplegar antes de la interfaz. No modifica los saldos históricos.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS inventory_revision integer NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public.update_order_atomic(
  p_id uuid, p_revision integer, p_patch jsonb
) RETURNS public.orders
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  prior public.orders;
  draft public.orders;
  line record;
  product public.products;
  reservation public.layaway_items;
  list_status text;
  delta integer;
  bought integer;
  requested_item jsonb;
  snapshot jsonb;
  pid uuid;
  qty integer;
  price numeric;
  extra numeric;
BEGIN
  IF NOT EXISTS (
    SELECT FROM public.user_roles r WHERE r.user_id = auth.uid() AND (
      (r.role = 'admin' AND auth.jwt()->>'aal' = 'aal2') OR
      (r.role IN ('empleado','vendedor','personalizado','inventario')
       AND coalesce(r.permissions @> '{"pedidos":true}'::jsonb, r.role IN ('empleado','vendedor')))
    )
  ) THEN RAISE EXCEPTION 'Se requiere permiso de pedidos' USING ERRCODE='42501'; END IF;

  SELECT * INTO prior FROM public.orders WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR prior."isDeleted" IS TRUE THEN RAISE EXCEPTION 'Pedido no disponible'; END IF;
  IF prior.inventory_revision IS DISTINCT FROM p_revision THEN
    RAISE EXCEPTION 'El pedido cambió. Vuelve a abrirlo antes de guardar.' USING ERRCODE='P0001';
  END IF;
  IF jsonb_typeof(p_patch) IS DISTINCT FROM 'object' OR
     p_patch - ARRAY['customerName','customerEmail','customerPhone','customerAddress','paymentMethod',
       'deliveryMethodId','shippingCompany','trackingNumber','status','items',
       'adminDiscountValue','adminDiscountType'] <> '{}'::jsonb
  THEN RAISE EXCEPTION 'Campos de pedido no permitidos'; END IF;
  draft := jsonb_populate_record(prior,p_patch);
  IF nullif(btrim(draft.status),'') IS NULL OR draft.total IS NULL OR draft.total < 0 THEN
    RAISE EXCEPTION 'Estado o total inválido';
  END IF;
  IF draft."deliveryMethodId" IS DISTINCT FROM prior."deliveryMethodId" THEN
    IF draft."deliveryMethodId" IS NULL THEN
      draft."deliveryCost" := 0;
      draft."deliveryMethodName" := NULL;
    ELSE
      SELECT cost,name INTO STRICT draft."deliveryCost",draft."deliveryMethodName"
        FROM public.delivery_methods WHERE id=draft."deliveryMethodId";
    END IF;
  END IF;

  IF jsonb_typeof(draft.items) IS DISTINCT FROM 'array' OR jsonb_array_length(draft.items)=0 THEN
    RAISE EXCEPTION 'El pedido debe contener productos';
  END IF;
  -- El navegador solo comunica cantidades. Conservar el precio histórico de las líneas
  -- existentes y tomar el precio de catálogo para las que se añaden.
  IF p_patch ? 'items' THEN
    draft.items := '[]'::jsonb;
    draft.subtotal := 0;
    FOR requested_item IN SELECT value FROM jsonb_array_elements(p_patch->'items') LOOP
      pid := coalesce(requested_item#>>'{product,id}',requested_item->>'product_id',requested_item->>'productId',requested_item->>'id')::uuid;
      qty := (requested_item->>'quantity')::integer;
      IF pid IS NULL OR qty IS NULL OR qty<1 THEN RAISE EXCEPTION 'Producto o cantidad inválida'; END IF;
      SELECT value INTO snapshot FROM jsonb_array_elements(prior.items)
        WHERE coalesce(value#>>'{product,id}',value->>'product_id',value->>'productId',value->>'id')::uuid=pid
        LIMIT 1;
      IF snapshot IS NULL THEN
        SELECT * INTO STRICT product FROM public.products WHERE id=pid;
        snapshot := jsonb_build_object('id',pid,'product_id',pid,'productId',pid,'sku',product.sku,
          'name',product.name,'image_url',product."imageUrl",'wrap_gift',false,
          'product',jsonb_build_object('id',pid,'name',product.name,'imageUrl',product."imageUrl",
            'sellingPrice',product."sellingPrice",'discountPrice',product."discountPrice"));
      END IF;
      price := coalesce((snapshot->>'price')::numeric,
        least(nullif((snapshot#>>'{product,discountPrice}')::numeric,0),
              (snapshot#>>'{product,sellingPrice}')::numeric));
      IF price IS NULL OR price<0 THEN RAISE EXCEPTION 'Precio de producto inválido'; END IF;
      draft.subtotal := draft.subtotal + round(price*qty,2);
      draft.items := draft.items || jsonb_build_array(snapshot || jsonb_build_object(
        'id',pid,'quantity',qty,'price',price,'total',round(price*qty,2)));
    END LOOP;
  END IF;
  IF p_patch ?| ARRAY['items','adminDiscountValue','adminDiscountType']
      OR draft."deliveryMethodId" IS DISTINCT FROM prior."deliveryMethodId" THEN
    draft."discountAmount" := coalesce((prior.coupon->>'discountValue')::numeric,0);
    IF prior.coupon->>'discountType'='percentage' THEN
      draft."discountAmount" := round(draft.subtotal*draft."discountAmount"/100,2);
    END IF;
    draft."discountAmount" := least(draft.subtotal,draft."discountAmount");
    extra := coalesce(draft."adminDiscountValue",0);
    IF extra<0 THEN RAISE EXCEPTION 'Descuento inválido'; END IF;
    IF draft."adminDiscountType"='percentage' THEN extra := round(draft.subtotal*extra/100,2); END IF;
    draft.total := greatest(0,draft.subtotal-draft."discountAmount"-extra)+coalesce(draft."deliveryCost",0);
  END IF;
  IF prior.layaway_id IS NOT NULL THEN
    SELECT status INTO STRICT list_status FROM public.layaways WHERE id=prior.layaway_id FOR UPDATE;
  END IF;

  -- Una sola diferencia por producto, incluso si se repite en varias líneas.
  -- El orden fijo de los bloqueos evita invertirlos entre dos pedidos simultáneos.
  FOR line IN
    WITH changes AS (
      SELECT item, CASE WHEN prior.status='Cancelado' THEN 0 ELSE -1 END AS sign
        FROM jsonb_array_elements(prior.items) item
      UNION ALL
      SELECT item, CASE WHEN draft.status='Cancelado' THEN 0 ELSE 1 END
        FROM jsonb_array_elements(draft.items) item
    )
    SELECT coalesce(item#>>'{product,id}',item->>'product_id',item->>'productId',item->>'id')::uuid AS pid,
           bool_and(coalesce((item->>'quantity')::integer>0,false)) AS valid,
           sum(sign*(item->>'quantity')::integer)::integer AS change
      FROM changes GROUP BY 1 ORDER BY 1
  LOOP
    IF line.pid IS NULL OR NOT line.valid THEN RAISE EXCEPTION 'Producto o cantidad inválida'; END IF;
    delta := line.change;
    CONTINUE WHEN delta=0;
    SELECT * INTO STRICT product FROM public.products WHERE id=line.pid FOR UPDATE;
    IF prior.layaway_id IS NOT NULL THEN
      SELECT * INTO STRICT reservation FROM public.layaway_items
       WHERE layaway_id=prior.layaway_id AND product_id=line.pid FOR UPDATE;
      bought := reservation.quantity_bought + delta;
      IF bought IS NULL OR bought<0 THEN RAISE EXCEPTION 'Reserva inconsistente'; END IF;
      IF list_status='active' THEN
        -- Solo las unidades que exceden la reserva consumen stock libre.
        delta := greatest(0,bought-reservation.quantity_reserved)
               - greatest(0,reservation.quantity_bought-reservation.quantity_reserved);
        UPDATE public.layaway_items SET quantity_bought=bought WHERE id=reservation.id;
      ELSE
        -- El trigger de una reserva cerrada devuelve las unidades liberadas.
        IF delta>0 THEN RAISE EXCEPTION 'No se puede ampliar un apartado cerrado'; END IF;
        UPDATE public.layaway_items SET quantity_bought=bought,
          quantity_reserved=least(quantity_reserved,bought) WHERE id=reservation.id;
        delta := delta + greatest(0,reservation.quantity_reserved-bought);
      END IF;
    END IF;
    IF product.stock IS NULL OR product.stock<delta THEN
      RAISE EXCEPTION 'Stock insuficiente para % (disponible: %, solicitado: %)', product.name,product.stock,delta;
    END IF;
    IF delta<>0 THEN UPDATE public.products SET stock=stock-delta WHERE id=line.pid; END IF;
  END LOOP;

  UPDATE public.orders SET
    "customerName"=draft."customerName", "customerEmail"=draft."customerEmail",
    "customerPhone"=draft."customerPhone", "customerAddress"=draft."customerAddress",
    "paymentMethod"=draft."paymentMethod", "deliveryMethodId"=draft."deliveryMethodId",
    "deliveryCost"=draft."deliveryCost", "deliveryMethodName"=draft."deliveryMethodName",
    "shippingCompany"=draft."shippingCompany", "trackingNumber"=draft."trackingNumber",
    status=draft.status, items=draft.items, subtotal=draft.subtotal,
    "discountAmount"=draft."discountAmount", "adminDiscountValue"=draft."adminDiscountValue",
    "adminDiscountType"=draft."adminDiscountType", total=draft.total,
    "cancelledAt"=CASE WHEN draft.status='Cancelado' THEN coalesce(prior."cancelledAt",now()) END,
    inventory_revision=prior.inventory_revision+1
  WHERE id=p_id RETURNING * INTO draft;
  RETURN draft;
END $$;
REVOKE ALL ON FUNCTION public.update_order_atomic(uuid,integer,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_order_atomic(uuid,integer,jsonb) TO authenticated;
COMMIT;
