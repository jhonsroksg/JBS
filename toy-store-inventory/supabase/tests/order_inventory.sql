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
  invalid_status text;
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
  INSERT INTO public.order_statuses(name) VALUES(payment);
  SET LOCAL ROLE authenticated;
  o := public.update_order_atomic(o.id,o.inventory_revision,jsonb_build_object('status',payment));
  BEGIN
    PERFORM public.trash_order_atomic(o.id,o.inventory_revision,'archive');
    RAISE EXCEPTION 'Se archivó un pedido activo';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Solo se pueden eliminar%' THEN RAISE; END IF;
  END;
  FOREACH invalid_status IN ARRAY ARRAY['QA-desconocido','cancelado','Cancelado ','',NULL] LOOP
    BEGIN
      PERFORM public.update_order_atomic(o.id,o.inventory_revision,jsonb_build_object(
        'status',invalid_status,'items',jsonb_build_array(jsonb_build_object('id',a,'quantity',4))));
      RAISE EXCEPTION 'Se aceptó un estado incorrecto';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE 'Estado%' AND SQLERRM NOT LIKE 'Usa el nombre%' THEN RAISE; END IF;
    END;
  END LOOP;
  RESET ROLE;
  IF (SELECT stock FROM public.products WHERE id=a)<>7 OR
     (SELECT status FROM public.orders WHERE id=o.id) IS DISTINCT FROM payment THEN
    RAISE EXCEPTION 'El rechazo alteró el pedido o el saldo';
  END IF;
  SET LOCAL ROLE authenticated;
  o := public.update_order_atomic(o.id,o.inventory_revision,'{"status":"Cancelado"}');
  o := public.update_order_atomic(o.id,o.inventory_revision,'{"status":"Cancelado"}');
  BEGIN
    PERFORM public.update_order_atomic(o.id,o.inventory_revision,'{"status":"Enviado"}');
    RAISE EXCEPTION 'Se omitió la reactivación';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Reactiva el pedido%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.trash_order_atomic(o.id,o.inventory_revision,'purge');
    RAISE EXCEPTION 'Se omitió la papelera';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Operación de papelera%' THEN RAISE; END IF;
  END;
  PERFORM public.trash_order_atomic(o.id,o.inventory_revision,'archive');
  BEGIN
    PERFORM public.trash_order_atomic(o.id,o.inventory_revision,'purge');
    RAISE EXCEPTION 'Se aceptó una versión anterior al archivo';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'El pedido cambió%' THEN RAISE; END IF;
  END;
  PERFORM public.trash_order_atomic(o.id,o.inventory_revision+1,'purge');
  RESET ROLE;
  IF EXISTS (SELECT FROM public.orders WHERE id=o.id) OR
     (SELECT stock FROM public.products WHERE id=a)<>10 THEN
    RAISE EXCEPTION 'Borrado o devolución de inventario incorrectos';
  END IF;
  RAISE NOTICE 'OK estados, logística de cancelación y papelera';
  RAISE NOTICE 'OK edición, cancelación, conflicto, reactivación y reversión';
END $test$;
ROLLBACK;
