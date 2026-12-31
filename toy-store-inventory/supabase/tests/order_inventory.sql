-- Solo para una instancia local sin notificaciones y con un empleado de prueba.
-- psql -X -v ON_ERROR_STOP=1 -f order_inventory.sql
BEGIN;
DO $test$
DECLARE
  actor uuid;
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  delivery uuid := gen_random_uuid();
  payment text := 'QA-' || a::text;
  o public.orders;
  changed jsonb;
  stale integer;
  amount integer;
BEGIN
  IF EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.orders'::regclass
             AND tgname='send-order-confirmation') THEN
    RAISE EXCEPTION 'Usar exclusivamente la instancia QA sin webhooks';
  END IF;
  SELECT user_id INTO STRICT actor FROM public.user_roles
    WHERE role='empleado' AND permissions @> '{"pedidos":true}' LIMIT 1;
  INSERT INTO public.products(id,name,stock,"sellingPrice") VALUES
    (a,'QA A',10,150),(b,'QA B',1,100);
  INSERT INTO public.payment_methods(name) VALUES(payment);
  INSERT INTO public.delivery_methods(id,name,cost) VALUES(delivery,payment,50);
  PERFORM public.create_order_atomic(jsonb_build_object(
    'items',jsonb_build_array(jsonb_build_object('id',a,'quantity',2)),
    'customerName','Prueba local','customerEmail',a::text||'@example.com',
    'customerPhone','99990000','paymentMethod',payment,'deliveryMethodId',delivery));
  SELECT * INTO STRICT o FROM public.orders WHERE "paymentMethod"=payment;
  IF (SELECT stock FROM public.products WHERE id=a)<>8 THEN RAISE EXCEPTION 'Venta inicial'; END IF;
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aal','aal1')::text,true);
  changed := jsonb_build_array(jsonb_build_object('id',a,'quantity',3));
  o := public.update_order_atomic(o.id,o.inventory_revision,jsonb_build_object('items',changed));
  IF o.total IS DISTINCT FROM 500 OR o.subtotal IS DISTINCT FROM 450
     OR (SELECT stock FROM public.products WHERE id=a)<>7 THEN RAISE EXCEPTION 'Edición'; END IF;
  stale := o.inventory_revision;
  o := public.update_order_atomic(o.id,stale,'{"status":"Cancelado"}');
  IF o."cancelledAt" IS NULL OR (SELECT stock FROM public.products WHERE id=a)<>10
    THEN RAISE EXCEPTION 'Devolución'; END IF;
  BEGIN
    PERFORM public.update_order_atomic(o.id,stale,'{"status":"Cancelado"}');
    RAISE EXCEPTION 'Se aceptó una revisión anterior';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'El pedido cambió%' THEN RAISE; END IF;
  END;
  o := public.update_order_atomic(o.id,o.inventory_revision,'{"status":"Pendiente"}');
  IF o."cancelledAt" IS NOT NULL OR (SELECT stock FROM public.products WHERE id=a)<>7
    THEN RAISE EXCEPTION 'Reactivación'; END IF;
  BEGIN
    PERFORM public.update_order_atomic(o.id,o.inventory_revision,jsonb_build_object('items',
      jsonb_build_array(jsonb_build_object('id',a,'quantity',4),jsonb_build_object('id',b,'quantity',2))));
    RAISE EXCEPTION 'Se aceptó un pedido sin existencias';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Stock insuficiente%' THEN RAISE; END IF;
  END;
  SELECT stock INTO amount FROM public.products WHERE id=a;
  IF amount IS DISTINCT FROM 7 OR (SELECT stock FROM public.products WHERE id=b)<>1
     OR (SELECT inventory_revision FROM public.orders WHERE id=o.id)<>o.inventory_revision
    THEN RAISE EXCEPTION 'Cambios parciales'; END IF;
  RAISE NOTICE 'OK edición, cancelación, conflicto, reactivación y reversión';
END $test$;
ROLLBACK;
