-- Solo para una instancia local sin notificaciones y con un empleado de prueba.
-- psql -X -v ON_ERROR_STOP=1 -f checkout_cost_reconciliation.sql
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
  req jsonb;
  receipt jsonb;
  metrics jsonb;
  manager uuid;
  variant jsonb;
BEGIN
  IF EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.orders'::regclass
             AND tgname='send-order-confirmation') THEN
    RAISE EXCEPTION 'Usar exclusivamente la instancia QA sin webhooks';
  END IF;
  SELECT user_id INTO STRICT actor FROM public.user_roles
    WHERE role='empleado' AND permissions @> '{"pedidos":true}' LIMIT 1;
  INSERT INTO public.products(id,name,stock,"sellingPrice","costPrice") VALUES
    (a,'QA A',10,150,50),(b,'QA B',1,100,25);
  INSERT INTO public.payment_methods(name) VALUES(payment);
  INSERT INTO public.delivery_methods(id,name,cost) VALUES(delivery,payment,50);
  req := jsonb_build_object('idempotencyKey',payment,
    'items',jsonb_build_array(jsonb_build_object('id',a,'quantity',2)),
    'customerName','Prueba local','customerEmail',a::text||'@example.com',
    'customerPhone','99990000','paymentMethod',payment,'deliveryMethodId',delivery);
  SET LOCAL ROLE anon;
  receipt := public.create_order_atomic(req);
  IF receipt ? 'customerEmail' OR receipt ? 'items' OR receipt->>'id' IS NULL THEN
    RAISE EXCEPTION 'Recibo no mínimo';
  END IF;
  IF public.create_order_atomic(req || '{"date":"2027-01-02"}') IS DISTINCT FROM
    receipt || '{"replayed":true}'::jsonb THEN RAISE EXCEPTION 'Reintento'; END IF;
  FOREACH variant IN ARRAY ARRAY[
    '{"customerEmail":"otro@example.invalid"}'::jsonb, '{"customerAddress":"Otra dirección"}'::jsonb,
    '{"paymentMethod":"Otro"}'::jsonb, '{"wrap_gift":true}'::jsonb,
    jsonb_set(req,'{items,0,quantity}','3')
  ] LOOP
    BEGIN
      PERFORM public.create_order_atomic(req || variant);
      RAISE EXCEPTION 'Se aceptó un intento diferente';
    EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
  END LOOP;
  RESET ROLE;
  IF has_function_privilege('anon','public.jbs_create_order_v18(jsonb)','EXECUTE')
    OR has_table_privilege('authenticated','public.checkout_receipts','SELECT')
    THEN RAISE EXCEPTION 'Permisos'; END IF;
  UPDATE public.products SET "costPrice"=90 WHERE id=a;
  SELECT * INTO STRICT o FROM public.orders WHERE "paymentMethod"=payment;
  IF (SELECT stock FROM public.products WHERE id=a)<>8 THEN RAISE EXCEPTION 'Venta inicial'; END IF;
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aal','aal1')::text,true);
  BEGIN
    PERFORM public.create_order_atomic(req);
    RAISE EXCEPTION 'Se aceptó un actor distinto';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
  changed := jsonb_build_array(jsonb_build_object('id',a,'quantity',3));
  o := public.update_order_atomic(o.id,o.inventory_revision,jsonb_build_object('items',changed));
  IF o.total IS DISTINCT FROM 500 OR o.subtotal IS DISTINCT FROM 450
     OR (SELECT stock FROM public.products WHERE id=a)<>7 THEN RAISE EXCEPTION 'Edición'; END IF;
  IF (SELECT sum(total_cost) FROM public.order_item_costs WHERE order_id=o.id) IS DISTINCT FROM 150
    THEN RAISE EXCEPTION 'Costo histórico tras cambiar de 2 a 3 unidades'; END IF;
  o := public.update_order_atomic(o.id,o.inventory_revision,jsonb_build_object(
    'items',changed || jsonb_build_array(jsonb_build_object('id',b,'quantity',1))));
  IF (SELECT sum(total_cost) FROM public.order_item_costs WHERE order_id=o.id) IS DISTINCT FROM 175
    THEN RAISE EXCEPTION 'Alta de línea'; END IF;
  o := public.update_order_atomic(o.id,o.inventory_revision,jsonb_build_object(
    'items',changed,'adminDiscountType','fixed','adminDiscountValue',20));
  IF (SELECT count(*) FROM public.order_item_costs WHERE order_id=o.id)<>1
    OR (SELECT stock FROM public.products WHERE id=b)<>1 THEN RAISE EXCEPTION 'Baja de línea'; END IF;
  BEGIN
    PERFORM public.get_sales_profitability_metrics(o.date,o.date);
    RAISE EXCEPTION 'Empleado accedió a costos';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  SELECT user_id INTO STRICT manager FROM public.user_roles WHERE role='admin' LIMIT 1;
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',manager,'role','authenticated','aal','aal2')::text,true);
  UPDATE public.orders SET returned_amount=30 WHERE id=o.id;
  metrics := public.get_sales_profitability_metrics(o.date,o.date);
  IF NOT metrics @> '{"grossSales":450,"returns":30,"discounts":20,"netSales":400,
    "shippingTotal":50,"pendingTotal":450,"billedTotal":450,"historicalCost":150,
    "grossProfit":250,"grossMarginPct":62.5,"costCoveragePct":100}' THEN
    RAISE EXCEPTION 'Conciliación: %',metrics;
  END IF;
  metrics := public.get_sales_profitability_metrics('2099-01-01','2099-01-02');
  IF NOT metrics @> '{"activeOrdersCount":0,"billedTotal":0,"collectedTotal":0,"pendingTotal":0}'
    THEN RAISE EXCEPTION 'Periodo vacío'; END IF;
  -- Simular una línea previa a la implantación del registro de costos.
  DELETE FROM public.order_item_costs WHERE order_id=o.id;
  o := public.update_order_atomic(o.id,o.inventory_revision,jsonb_build_object(
    'items',jsonb_build_array(jsonb_build_object('id',a,'quantity',2))));
  metrics := public.get_sales_profitability_metrics(o.date,o.date);
  IF NOT metrics @> '{"historicalCost":null,"grossProfit":null,"isMarginAvailable":false}'
    THEN RAISE EXCEPTION 'No se debe inferir el costo faltante'; END IF;
  o := public.update_order_atomic(o.id,o.inventory_revision,'{"status":"Cancelado"}');
  metrics := public.get_sales_profitability_metrics(o.date,o.date);
  IF NOT metrics @> '{"cancelledCount":1,"netSales":0,"billedTotal":0,"collectedTotal":0,"pendingTotal":0,"grossProfit":null}'
    OR (SELECT stock FROM public.products WHERE id=a)<>10 THEN RAISE EXCEPTION 'Cancelación'; END IF;
END $test$;
ROLLBACK;
