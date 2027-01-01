-- ============================================================================
-- ROLLBACK 14: REVERTIR KARDEX DE INVENTARIO SIN DESTRUIR HISTORIAL
-- FECHA: 2027-01-01
-- NOTA:
--   1. Mantiene el trigger de auditoría en products y las RPCs operativas de Kardex.
--   2. Conserva intactas public.inventory_kardex, public.inventory_kardex_cutoffs,
--      trg_kardex_immutable, jbs_prevent_kardex_mutation() y has_inventory_permission()
--      para no destruir movimientos históricos ni romper políticas RLS de solo lectura.
--   3. Restaura íntegramente las 6 funciones de pedidos/apartados mediante
--      CREATE OR REPLACE FUNCTION con sus definiciones, atributos y ACLs originales.
--   4. Evaluación de permiso PUBLIC (=X/postgres):
--      - En el estado previo a la migración 14, create_order_atomic y las 4
--        funciones trigger conservaban el permiso por defecto PUBLIC (=X/postgres).
--      - Las 4 funciones trigger retornan TRIGGER (no invocables vía RPC/PostgREST).
--      - create_order_atomic ya es ejecutable por anon para el checkout público.
--      - update_order_atomic mantiene REVOKE ALL FROM PUBLIC, anon (solo authenticated/service_role).
-- ============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.products IN SHARE ROW EXCLUSIVE MODE;
CREATE OR REPLACE FUNCTION public.jbs_products_kardex_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_type TEXT;
  v_reason TEXT;
  v_ref_type TEXT;
  v_ref_id TEXT;
  v_actor_scope TEXT;
  v_actor_id UUID;
  v_sku TEXT;
  v_name TEXT;
  v_delta INTEGER;
BEGIN
  v_actor_id := auth.uid();
  v_type := NULLIF(BTRIM(current_setting('jbs.kardex_type', true)), '');
  v_reason := NULLIF(BTRIM(current_setting('jbs.kardex_reason', true)), '');
  v_ref_type := NULLIF(BTRIM(current_setting('jbs.kardex_ref_type', true)), '');
  v_ref_id := NULLIF(BTRIM(current_setting('jbs.kardex_ref_id', true)), '');
  v_actor_scope := NULLIF(BTRIM(current_setting('jbs.kardex_actor_scope', true)), '');

  IF v_actor_scope IS NULL THEN
    v_actor_scope := CASE WHEN v_actor_id IS NOT NULL THEN 'admin' ELSE 'system' END;
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_sku := COALESCE(NULLIF(BTRIM(NEW.sku), ''), 'SIN-SKU-' || left(NEW.id::text, 8));
    v_name := COALESCE(NULLIF(BTRIM(NEW.name), ''), 'Producto');
    IF NOT EXISTS (
      SELECT 1 FROM public.inventory_kardex
      WHERE product_id = NEW.id AND movement_type = 'SALDO_INICIAL'
    ) THEN
      INSERT INTO public.inventory_kardex (
        product_id, sku, product_name, movement_type,
        quantity_delta, previous_stock, new_stock,
        reason, reference_type, reference_id,
        actor_scope, actor_id
      ) VALUES (
        NEW.id, v_sku, v_name, 'SALDO_INICIAL',
        COALESCE(NEW.stock, 0), 0, COALESCE(NEW.stock, 0),
        COALESCE(v_reason, 'Alta de producto / Saldo inicial'),
        COALESCE(v_ref_type, 'product'),
        COALESCE(v_ref_id, NEW.id::text),
        v_actor_scope, v_actor_id
      );
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.stock IS NOT DISTINCT FROM OLD.stock THEN
      RETURN NEW;
    END IF;

    v_reason := COALESCE(v_reason, 'Movimiento durante reversión');
    v_ref_type := COALESCE(v_ref_type, 'rollback');
    v_delta := COALESCE(NEW.stock, 0) - COALESCE(OLD.stock, 0);
    v_sku := COALESCE(NULLIF(BTRIM(NEW.sku), ''), NULLIF(BTRIM(OLD.sku), ''), 'SIN-SKU-' || left(NEW.id::text, 8));
    v_name := COALESCE(NULLIF(BTRIM(NEW.name), ''), NULLIF(BTRIM(OLD.name), ''), 'Producto');

    INSERT INTO public.inventory_kardex (
      product_id, sku, product_name, movement_type,
      quantity_delta, previous_stock, new_stock,
      reason, reference_type, reference_id,
      actor_scope, actor_id
    ) VALUES (
      NEW.id, v_sku, v_name,
      COALESCE(v_type, 'AJUSTE_MANUAL'),
      v_delta, COALESCE(OLD.stock, 0), COALESCE(NEW.stock, 0),
      COALESCE(v_reason, 'Ajuste de inventario'),
      COALESCE(v_ref_type, 'product'),
      COALESCE(v_ref_id, NEW.id::text),
      v_actor_scope, v_actor_id
    );
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF COALESCE(OLD.stock, 0) <> 0 THEN
      v_sku := COALESCE(NULLIF(BTRIM(OLD.sku), ''), 'SIN-SKU-' || left(OLD.id::text, 8));
      v_name := COALESCE(NULLIF(BTRIM(OLD.name), ''), 'Producto');
      INSERT INTO public.inventory_kardex (
        product_id, sku, product_name, movement_type,
        quantity_delta, previous_stock, new_stock,
        reason, reference_type, reference_id,
        actor_scope, actor_id
      ) VALUES (
        OLD.id, v_sku, v_name, 'BAJA_PRODUCTO',
        -OLD.stock, OLD.stock, 0,
        COALESCE(v_reason, 'Retiro de producto del catálogo'),
        'product', OLD.id::text,
        v_actor_scope, v_actor_id
      );
    END IF;
    RETURN OLD;
  END IF;

  RETURN NULL;
END;
$$;

DROP FUNCTION IF EXISTS public.init_kardex_opening_balances();
DROP FUNCTION IF EXISTS public.create_kardex_cutoff(UUID);
DROP FUNCTION IF EXISTS public.adjust_product_stock_atomic(UUID, INTEGER, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.get_inventory_kardex_page(TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, INTEGER);
DROP FUNCTION IF EXISTS public.get_inventory_kardex_reconciliation(TEXT);

-- ============================================================================
-- Restauración íntegra de las 6 funciones previas a la migración 14
-- ============================================================================
CREATE OR REPLACE FUNCTION public.create_order_atomic(order_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    new_order RECORD;
    v_items JSONB;
    is_layaway BOOLEAN := FALSE;
    v_layaway_id UUID := NULL;
    v_layaway_rec RECORD;
    v_delivery_type TEXT;
    
    v_norm_name TEXT;
    v_norm_email TEXT;
    v_norm_phone TEXT;
    v_norm_address TEXT;
    v_norm_dept TEXT;
    v_norm_muni TEXT;
    v_existing_customer_id UUID;
    v_customer_id UUID;
    
    v_payment_method_input TEXT;
    v_canonical_payment_method TEXT;
    
    r_item RECORD;
    v_prod_rec RECORD;
    v_layaway_item RECORD;
    v_unit_price NUMERIC(12,2);
    v_item_total NUMERIC(12,2);
    v_remaining_reserved INT;
    v_extra_to_deduct INT;
    v_official_items JSONB := '[]'::JSONB;
    
    v_subtotal NUMERIC(12,2) := 0.00;
    v_discount NUMERIC(12,2) := 0.00;
    v_delivery_cost NUMERIC(12,2) := 0.00;
    v_delivery_name TEXT;
    v_delivery_id UUID := NULL;
    v_total NUMERIC(12,2) := 0.00;
    
    v_coupon_param JSONB;
    v_coupon_code TEXT := NULL;
    v_coupon_id UUID := NULL;
    v_coupon_rec RECORD;
    v_official_coupon JSONB := NULL;
    v_delivery_method_param TEXT;
    v_del_rec RECORD;
BEGIN
    PERFORM set_config('jbs.in_atomic_order', 'true', true);

    v_norm_name := TRIM(COALESCE(order_data->>'customerName', ''));
    IF v_norm_name = '' OR LENGTH(v_norm_name) < 2 OR LENGTH(v_norm_name) > 150 THEN
        RAISE EXCEPTION 'El nombre del cliente debe tener entre 2 y 150 caracteres.';
    END IF;

    v_norm_email := LOWER(TRIM(COALESCE(order_data->>'customerEmail', '')));
    IF v_norm_email = '' OR v_norm_email !~* '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' THEN
        RAISE EXCEPTION 'El formato del correo electrónico "%" no es válido.', v_norm_email;
    END IF;

    v_norm_phone := REGEXP_REPLACE(TRIM(COALESCE(order_data->>'customerPhone', '')), '[^0-9\+\-\s\(\)]', '', 'g');
    IF v_norm_phone = '' OR LENGTH(v_norm_phone) < 7 OR LENGTH(v_norm_phone) > 25 THEN
        RAISE EXCEPTION 'El número de teléfono debe tener entre 7 y 25 caracteres.';
    END IF;

    v_norm_address := TRIM(COALESCE(order_data->>'customerAddress', ''));
    v_norm_dept := TRIM(COALESCE(order_data->>'department', 'Francisco Morazán'));
    v_norm_muni := TRIM(COALESCE(order_data->>'municipality', 'Distrito Central'));

    v_items := order_data->'items';
    IF v_items IS NULL OR jsonb_typeof(v_items) != 'array' OR jsonb_array_length(v_items) = 0 THEN
        RAISE EXCEPTION 'El pedido debe contener al menos un producto válido en el carrito.';
    END IF;

    v_payment_method_input := TRIM(COALESCE(order_data->>'paymentMethod', ''));
    SELECT name INTO v_canonical_payment_method FROM public.payment_methods WHERE LOWER(TRIM(name)) = LOWER(v_payment_method_input) LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'El método de pago "%" no es válido o no está disponible.', v_payment_method_input; END IF;

    is_layaway := COALESCE((order_data->>'is_layaway_order')::BOOLEAN, false);
    IF (order_data->>'layaway_id' IS NOT NULL AND TRIM(order_data->>'layaway_id') != '') OR
       (order_data->>'layaway_code' IS NOT NULL AND TRIM(order_data->>'layaway_code') != '') THEN
        is_layaway := TRUE;
        
        IF order_data->>'layaway_code' IS NOT NULL AND TRIM(order_data->>'layaway_code') != '' THEN
            SELECT * INTO v_layaway_rec FROM public.layaways WHERE UPPER(code) = UPPER(TRIM(order_data->>'layaway_code')) LIMIT 1;
        ELSE
            BEGIN
                v_layaway_id := (order_data->>'layaway_id')::UUID;
                SELECT * INTO v_layaway_rec FROM public.layaways WHERE id = v_layaway_id LIMIT 1;
            EXCEPTION WHEN OTHERS THEN
                SELECT * INTO v_layaway_rec FROM public.layaways WHERE UPPER(code) = UPPER(TRIM(order_data->>'layaway_id')) LIMIT 1;
            END;
        END IF;

        IF NOT FOUND OR v_layaway_rec.id IS NULL THEN RAISE EXCEPTION 'El apartado especificado no existe o no es válido.'; END IF;
        IF v_layaway_rec.status != 'active' THEN RAISE EXCEPTION 'El apartado no se encuentra activo.'; END IF;
        IF v_layaway_rec.expires_at IS NOT NULL AND v_layaway_rec.expires_at < now() THEN RAISE EXCEPTION 'El apartado ha expirado.'; END IF;
        v_layaway_id := v_layaway_rec.id;
    END IF;

    v_delivery_type := LOWER(TRIM(COALESCE(order_data->>'delivery_type', 'standard')));

    FOR r_item IN 
        SELECT 
            COALESCE(x.product_id, x.id, x."productId")::UUID AS product_id,
            SUM(x.quantity)::INT AS total_qty,
            BOOL_OR(COALESCE(x.wrap_gift, false)) AS wrap_gift
        FROM jsonb_to_recordset(v_items) AS x(id TEXT, product_id TEXT, "productId" TEXT, quantity NUMERIC, wrap_gift BOOLEAN)
        GROUP BY COALESCE(x.product_id, x.id, x."productId")::UUID
        ORDER BY product_id
    LOOP
        SELECT id, name, sku, "sellingPrice", "discountPrice", stock, "imageUrl"
        INTO v_prod_rec FROM public.products WHERE id = r_item.product_id FOR UPDATE;

        IF NOT FOUND THEN RAISE EXCEPTION 'El producto con ID % ya no existe.', r_item.product_id; END IF;

        IF v_prod_rec."discountPrice" IS NOT NULL AND v_prod_rec."discountPrice" > 0 AND v_prod_rec."discountPrice" < v_prod_rec."sellingPrice" THEN
            v_unit_price := ROUND(v_prod_rec."discountPrice"::NUMERIC, 2);
        ELSE
            v_unit_price := ROUND(v_prod_rec."sellingPrice"::NUMERIC, 2);
        END IF;

        v_item_total := ROUND((v_unit_price * r_item.total_qty), 2);
        v_subtotal := v_subtotal + v_item_total;

        IF is_layaway = TRUE AND v_layaway_id IS NOT NULL THEN
            SELECT * INTO v_layaway_item FROM public.layaway_items WHERE layaway_id = v_layaway_id AND product_id = r_item.product_id FOR UPDATE;
            IF NOT FOUND THEN RAISE EXCEPTION 'El producto "%" no pertenece al apartado especificado.', v_prod_rec.name; END IF;

            v_remaining_reserved := v_layaway_item.quantity_reserved - v_layaway_item.quantity_bought;
            v_extra_to_deduct := CASE WHEN v_remaining_reserved > 0 THEN (CASE WHEN r_item.total_qty > v_remaining_reserved THEN r_item.total_qty - v_remaining_reserved ELSE 0 END) ELSE r_item.total_qty END;

            IF v_extra_to_deduct > 0 THEN
                IF v_prod_rec.stock < v_extra_to_deduct THEN
                    RAISE EXCEPTION 'STOCK_INSUFICIENTE:%|disponible:%|solicitado:%', v_prod_rec.name, v_prod_rec.stock, v_extra_to_deduct;
                END IF;
                UPDATE public.products SET stock = stock - v_extra_to_deduct WHERE id = r_item.product_id;
            END IF;

            UPDATE public.layaway_items SET quantity_bought = quantity_bought + r_item.total_qty WHERE id = v_layaway_item.id;
        ELSE
            IF v_prod_rec.stock < r_item.total_qty THEN
                RAISE EXCEPTION 'STOCK_INSUFICIENTE:%|disponible:%|solicitado:%', v_prod_rec.name, v_prod_rec.stock, r_item.total_qty;
            END IF;
            UPDATE public.products SET stock = stock - r_item.total_qty WHERE id = r_item.product_id;
        END IF;

        v_official_items := v_official_items || jsonb_build_object(
            'id', v_prod_rec.id,
            'product_id', v_prod_rec.id,
            'productId', v_prod_rec.id,
            'name', v_prod_rec.name,
            'sku', COALESCE(v_prod_rec.sku, ''),
            'price', v_unit_price,
            'quantity', r_item.total_qty,
            'total', v_item_total,
            'image_url', COALESCE(v_prod_rec."imageUrl", ''),
            'wrap_gift', r_item.wrap_gift,
            'product', jsonb_build_object(
                'id', v_prod_rec.id,
                'name', v_prod_rec.name,
                'sellingPrice', v_prod_rec."sellingPrice",
                'discountPrice', v_prod_rec."discountPrice"
            )
        );
    END LOOP;

    -- Cupones
    v_coupon_param := order_data->'coupon';
    IF v_coupon_param IS NOT NULL AND jsonb_typeof(v_coupon_param) = 'object' THEN
        v_coupon_code := UPPER(TRIM(COALESCE(v_coupon_param->>'code', '')));
        IF v_coupon_param->>'id' IS NOT NULL THEN
            BEGIN v_coupon_id := (v_coupon_param->>'id')::UUID; EXCEPTION WHEN OTHERS THEN v_coupon_id := NULL; END;
        END IF;
    ELSIF order_data->>'couponCode' IS NOT NULL THEN
        v_coupon_code := UPPER(TRIM(order_data->>'couponCode'));
    END IF;

    IF v_coupon_code IS NOT NULL AND v_coupon_code != '' THEN
        SELECT id, code, "discountType", "discountValue", "isActive" INTO v_coupon_rec FROM public.coupons
        WHERE (UPPER(code) = v_coupon_code OR (v_coupon_id IS NOT NULL AND id = v_coupon_id)) AND "isActive" = true LIMIT 1;

        IF FOUND THEN
            v_discount := CASE WHEN v_coupon_rec."discountType" = 'percentage' THEN ROUND((v_subtotal * (v_coupon_rec."discountValue"::NUMERIC / 100.0)), 2) ELSE ROUND(v_coupon_rec."discountValue"::NUMERIC, 2) END;
            v_discount := LEAST(v_discount, v_subtotal);
            v_official_coupon := jsonb_build_object('id', v_coupon_rec.id, 'code', v_coupon_rec.code, 'discountType', v_coupon_rec."discountType", 'discountValue', v_coupon_rec."discountValue");
        END IF;
    END IF;

    -- Envío
    IF v_delivery_type = 'party' THEN
        v_delivery_cost := 0.00;
        v_delivery_name := 'Entregar directamente el día de la fiesta';
    ELSIF v_delivery_type = 'pickup' OR LOWER(TRIM(COALESCE(order_data->>'deliveryMethodName', ''))) LIKE '%reco%' THEN
        v_delivery_cost := 0.00;
        v_delivery_name := 'Recoger en tienda';
    ELSE
        v_delivery_method_param := NULLIF(TRIM(COALESCE(order_data->>'deliveryMethodId', '')), '');
        IF v_delivery_method_param IS NULL THEN RAISE EXCEPTION 'Debe seleccionar un método de envío válido.'; END IF;
        BEGIN v_delivery_id := v_delivery_method_param::UUID; EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'Método de envío no válido.'; END;
        SELECT id, name, cost INTO v_del_rec FROM public.delivery_methods WHERE id = v_delivery_id LIMIT 1;
        IF NOT FOUND THEN RAISE EXCEPTION 'El método de envío seleccionado no existe.'; END IF;
        v_delivery_cost := ROUND(COALESCE(v_del_rec.cost, 0.00)::NUMERIC, 2);
        v_delivery_name := v_del_rec.name;
    END IF;

    v_total := GREATEST(v_subtotal - v_discount, 0.00) + v_delivery_cost;

    -- Cliente
    SELECT id INTO v_existing_customer_id FROM public.customers WHERE LOWER(email) = v_norm_email FOR UPDATE;
    IF FOUND THEN
        UPDATE public.customers
        SET name = v_norm_name, phone = COALESCE(NULLIF(v_norm_phone, ''), phone), address = COALESCE(NULLIF(v_norm_address, ''), address), "totalOrders" = COALESCE("totalOrders", 0) + 1
        WHERE id = v_existing_customer_id RETURNING id INTO v_customer_id;
    ELSE
        INSERT INTO public.customers (name, email, phone, address, "totalOrders", created_at)
        VALUES (v_norm_name, v_norm_email, v_norm_phone, v_norm_address, 1, NOW()) RETURNING id INTO v_customer_id;
    END IF;

    INSERT INTO public.orders (
        customer_id, "customerName", "customerEmail", "customerPhone", "customerAddress", department, municipality,
        "paymentMethod", "deliveryMethodId", "deliveryMethodName", items, subtotal, coupon, "discountAmount",
        "deliveryCost", total, status, date, is_layaway_order, layaway_id, delivery_type, wrap_gift
    ) VALUES (
        v_customer_id, v_norm_name, v_norm_email, v_norm_phone, v_norm_address, v_norm_dept, v_norm_muni,
        v_canonical_payment_method, v_delivery_id, v_delivery_name, v_official_items, v_subtotal, v_official_coupon,
        v_discount, v_delivery_cost, v_total, 'Pendiente', NOW(), is_layaway, v_layaway_id, v_delivery_type,
        COALESCE((order_data->>'wrap_gift')::BOOLEAN, false)
    ) RETURNING * INTO new_order;

    RETURN to_jsonb(new_order);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.handle_layaway_status_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    item RECORD;
    remaining_reserved INT;
BEGIN
    IF OLD.status = 'active' AND NEW.status IN ('cancelled', 'expired') THEN
        FOR item IN SELECT * FROM layaway_items WHERE layaway_id = NEW.id
        LOOP
            remaining_reserved := item.quantity_reserved - item.quantity_bought;
            IF remaining_reserved > 0 THEN
                -- Ajustar quantity_reserved para que coincida con quantity_bought (liberar reserva).
                -- ESTO disparará el trigger "trg_update_product_stock_on_layaway_item_update" 
                -- el cual se encargará automáticamente de devolver el stock sobrante al inventario.
                UPDATE layaway_items
                SET quantity_reserved = quantity_bought
                WHERE id = item.id;
            END IF;
        END LOOP;
    END IF;
    RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.reserve_product_stock()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    current_stock INT;
    prod_name TEXT;
BEGIN
    -- Bloquear el producto para prevenir condiciones de carrera
    SELECT stock, name INTO current_stock, prod_name
    FROM products
    WHERE id = NEW.product_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Producto con ID % no encontrado.', NEW.product_id;
    END IF;

    IF current_stock < NEW.quantity_reserved THEN
        RAISE EXCEPTION 'Stock insuficiente para reservar "%": solicitado %, disponible %.', prod_name, NEW.quantity_reserved, current_stock;
    END IF;

    -- Reducir el stock disponible
    UPDATE products
    SET stock = stock - NEW.quantity_reserved
    WHERE id = NEW.product_id;

    RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.return_product_stock_on_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    remaining_reserved INT;
BEGIN
    remaining_reserved := OLD.quantity_reserved - OLD.quantity_bought;
    IF remaining_reserved > 0 THEN
        UPDATE products
        SET stock = stock + remaining_reserved
        WHERE id = OLD.product_id;
    END IF;
    RETURN OLD;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.update_order_atomic(p_id uuid, p_revision integer, p_patch jsonb)
 RETURNS orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
END $function$
;

CREATE OR REPLACE FUNCTION public.update_product_stock_on_layaway_item_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    current_stock INT;
    prod_name TEXT;
    diff INT;
BEGIN
    -- Si la cantidad reservada ha cambiado
    IF NEW.quantity_reserved IS DISTINCT FROM OLD.quantity_reserved THEN
        
        -- Regla de negocio: No se puede reducir la reserva por debajo de lo que ya se compró
        IF NEW.quantity_reserved < NEW.quantity_bought THEN
            RAISE EXCEPTION 'No se puede reducir la cantidad reservada a % porque ya se han comprado % unidades.', NEW.quantity_reserved, NEW.quantity_bought;
        END IF;

        -- Bloquear el producto para lectura/escritura concurrente
        SELECT stock, name INTO current_stock, prod_name
        FROM products
        WHERE id = NEW.product_id
        FOR UPDATE;

        IF NOT FOUND THEN
            -- Si el producto fue eliminado de la base de datos, no hacemos nada y permitimos
            -- que la cantidad reservada cambie (por ejemplo, durante cancelaciones).
            RETURN NEW;
        END IF;

        IF NEW.quantity_reserved > OLD.quantity_reserved THEN
            -- Se aumentó la reserva, debemos descontar stock del inventario
            diff := NEW.quantity_reserved - OLD.quantity_reserved;
            
            IF current_stock < diff THEN
                RAISE EXCEPTION 'Stock insuficiente para añadir "%": se requieren %, disponible %.', prod_name, diff, current_stock;
            END IF;

            UPDATE products
            SET stock = stock - diff
            WHERE id = NEW.product_id;
            
        ELSIF NEW.quantity_reserved < OLD.quantity_reserved THEN
            -- Se disminuyó la reserva, debemos devolver stock al inventario
            diff := OLD.quantity_reserved - NEW.quantity_reserved;
            
            UPDATE products
            SET stock = stock + diff
            WHERE id = NEW.product_id;
        END IF;

    END IF;

    RETURN NEW;
END;
$function$
;


-- ============================================================================
-- Restauración exacta de permisos (ACL) previos a la migración 14
-- ============================================================================
GRANT ALL ON FUNCTION public.create_order_atomic(jsonb) TO postgres;
GRANT EXECUTE ON FUNCTION public.create_order_atomic(jsonb) TO PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.update_order_atomic(uuid, integer, jsonb) FROM PUBLIC, anon;
GRANT ALL ON FUNCTION public.update_order_atomic(uuid, integer, jsonb) TO postgres;
GRANT EXECUTE ON FUNCTION public.update_order_atomic(uuid, integer, jsonb) TO authenticated, service_role;

GRANT ALL ON FUNCTION public.reserve_product_stock() TO postgres;
GRANT EXECUTE ON FUNCTION public.reserve_product_stock() TO PUBLIC, anon, authenticated, service_role;

GRANT ALL ON FUNCTION public.return_product_stock_on_delete() TO postgres;
GRANT EXECUTE ON FUNCTION public.return_product_stock_on_delete() TO PUBLIC, anon, authenticated, service_role;

GRANT ALL ON FUNCTION public.handle_layaway_status_update() TO postgres;
GRANT EXECUTE ON FUNCTION public.handle_layaway_status_update() TO PUBLIC, anon, authenticated, service_role;

GRANT ALL ON FUNCTION public.update_product_stock_on_layaway_item_update() TO postgres;
GRANT EXECUTE ON FUNCTION public.update_product_stock_on_layaway_item_update() TO PUBLIC, anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
