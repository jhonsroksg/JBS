BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
-- Mantener el costo original por producto. Un alta posterior usa el costo en
-- el momento de agregarla. Nunca asignar retrospectivamente el costo actual.
CREATE OR REPLACE FUNCTION public.jbs_sync_order_costs(
  target uuid, previous_items jsonb, current_items jsonb
) RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  history jsonb;
BEGIN
  SELECT coalesce(jsonb_object_agg(product_id::text,price),'{}'::jsonb)
  INTO history FROM (
    SELECT product_id, CASE WHEN count(unit_cost)=count(*) AND min(unit_cost)=max(unit_cost)
      THEN min(unit_cost) END price
    FROM public.order_item_costs WHERE order_id=target AND product_id IS NOT NULL
    GROUP BY product_id
  ) s;

  DELETE FROM public.order_item_costs WHERE order_id=target;
  INSERT INTO public.order_item_costs(order_id,product_id,sku,quantity,unit_cost,total_cost)
  WITH lines AS (
    SELECT coalesce(x.product_id,x.id,x."productId")::uuid pid, x.quantity qty, x.sku
    FROM jsonb_to_recordset(current_items) x(product_id text,id text,"productId" text,quantity integer,sku text)
  ), priced AS (
    SELECT l.*,p.sku product_sku, CASE
      WHEN history ? l.pid::text THEN (history->>l.pid::text)::numeric
      WHEN EXISTS (SELECT FROM jsonb_array_elements(previous_items) old_item
        WHERE coalesce(old_item->>'product_id',old_item->>'id',old_item->>'productId')::uuid=l.pid) THEN NULL
      WHEN p."costPrice">=0 THEN round(p."costPrice"::numeric,2)
    END price
    FROM lines l LEFT JOIN public.products p ON p.id=l.pid
  )
  SELECT target,pid,coalesce(nullif(sku,''),product_sku,''),qty,price,price*qty FROM priced;
END $$;
REVOKE ALL ON FUNCTION public.jbs_sync_order_costs(uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.jbs_order_costs_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM public.jbs_sync_order_costs(NEW.id,OLD.items,NEW.items);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.jbs_order_costs_changed() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER jbs_order_costs_after_edit AFTER UPDATE OF items ON public.orders
FOR EACH ROW WHEN (OLD.items IS DISTINCT FROM NEW.items)
EXECUTE FUNCTION public.jbs_order_costs_changed();

-- Reparar solo pedidos con evidencia histórica y cantidades divergentes.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT o.id,o.items FROM public.orders o
    WHERE jsonb_typeof(o.items)='array'
      AND EXISTS(SELECT FROM public.order_item_costs WHERE order_id=o.id)
      AND (SELECT jsonb_agg(jsonb_build_array(product_id,quantity) ORDER BY product_id,quantity)
           FROM public.order_item_costs WHERE order_id=o.id)
      IS DISTINCT FROM (SELECT jsonb_agg(jsonb_build_array(pid,qty) ORDER BY pid,qty)
           FROM (SELECT coalesce(x->>'product_id',x->>'id',x->>'productId')::uuid pid,
             (x->>'quantity')::integer qty FROM jsonb_array_elements(o.items) x) lines)
  LOOP
    PERFORM public.jbs_sync_order_costs(r.id,r.items,r.items);
  END LOOP;
END $$;
COMMIT;
