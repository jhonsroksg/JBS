-- Pruebas de aceptación Misión 02 · Kardex de inventario
-- Ejecutar en copia aislada tras aplicar 14_20261231_inventory_kardex.sql
-- psql -X -v ON_ERROR_STOP=1 -f kardex_acceptance.sql

BEGIN;

DO $kardex_test$
DECLARE
  v_admin UUID := gen_random_uuid();
  v_emp_prod UUID := gen_random_uuid();
  v_emp_no_prod UUID := gen_random_uuid();
  v_prod_a UUID := gen_random_uuid();
  v_prod_b UUID := gen_random_uuid();
  v_prod_c UUID := gen_random_uuid();
  v_prod_d UUID := gen_random_uuid();
  v_del_id UUID := gen_random_uuid();
  v_pay_name TEXT := 'QA-KARDEX-' || left(v_admin::text, 8);
  v_layaway_id UUID;
  v_layaway_code TEXT := 'LAY-KDX-' || left(v_admin::text, 6);
  v_layaway_exp_id UUID;
  v_layaway_exp_code TEXT := 'LAY-EXP-' || left(v_admin::text, 6);
  v_order_json JSONB;
  v_order_id UUID;
  v_order Public.orders;
  v_deltas INTEGER[];
  v_count INTEGER;
  v_recon JSONB;
  v_page JSONB;
BEGIN
  IF EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.orders'::regclass AND tgname='send-order-confirmation') THEN
    RAISE EXCEPTION 'Usar copia aislada sin webhooks';
  END IF;

  -- Actores de prueba
  INSERT INTO auth.users (id, email) VALUES
    (v_admin, v_admin::text || '@example.invalid'),
    (v_emp_prod, v_emp_prod::text || '@example.invalid'),
    (v_emp_no_prod, v_emp_no_prod::text || '@example.invalid');

  INSERT INTO public.user_roles (user_id, email, role, permissions) VALUES
    (v_admin, v_admin::text || '@example.invalid', 'admin', '{"productos":true,"pedidos":true}'::jsonb),
    (v_emp_prod, v_emp_prod::text || '@example.invalid', 'inventario', '{"productos":true,"pedidos":false}'::jsonb),
    (v_emp_no_prod, v_emp_no_prod::text || '@example.invalid', 'vendedor', '{"productos":false,"pedidos":true}'::jsonb);

  INSERT INTO public.payment_methods (name) VALUES (v_pay_name);
  INSERT INTO public.delivery_methods (id, name, cost) VALUES (v_del_id, v_pay_name, 50);

  -- Productos ficticios
  INSERT INTO public.products (id, sku, name, stock, "sellingPrice") VALUES
    (v_prod_a, 'KDX-A', 'Producto Kardex A', 10, 100),
    (v_prod_b, 'KDX-B', 'Producto Kardex B', 10, 200),
    (v_prod_c, 'KDX-C', 'Producto Kardex C', 1, 150),
    (v_prod_d, 'KDX-D', 'Producto Kardex D', 10, 120);

  -- Verificar SALDO_INICIAL idempotente
  IF public.init_kardex_opening_balances() <> 0 THEN
    RAISE EXCEPTION 'init_kardex_opening_balances no debe duplicar saldos iniciales';
  END IF;

  -- ESCENARIO 1: 10 unidades -> vende 2 -> edita a 3 -> cancela -> repite cancelación -> reactiva
  -- Espera stock: 8, 7, 10, 10, 7 y deltas: -2, -1, +3, -3 (sin línea extra al repetir cancelación)
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_order_json := public.create_order_atomic(jsonb_build_object(
    'items', jsonb_build_array(jsonb_build_object('id', v_prod_a, 'quantity', 2)),
    'customerName', 'Comprador Ficticio',
    'customerEmail', 'comprador@example.invalid',
    'customerPhone', '99990001',
    'paymentMethod', v_pay_name,
    'deliveryMethodId', v_del_id
  ));
  v_order_id := (v_order_json->>'id')::uuid;
  IF (SELECT stock FROM public.products WHERE id = v_prod_a) <> 8 THEN RAISE EXCEPTION 'Escenario 1: esperaba 8 tras venta'; END IF;

  v_order := public.update_order_atomic(v_order_id, 0, jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', v_prod_a, 'quantity', 3))));
  IF (SELECT stock FROM public.products WHERE id = v_prod_a) <> 7 THEN RAISE EXCEPTION 'Escenario 1: esperaba 7 tras edición a 3'; END IF;

  v_order := public.update_order_atomic(v_order_id, v_order.inventory_revision, '{"status":"Cancelado"}'::jsonb);
  IF (SELECT stock FROM public.products WHERE id = v_prod_a) <> 10 THEN RAISE EXCEPTION 'Escenario 1: esperaba 10 tras cancelar'; END IF;

  v_order := public.update_order_atomic(v_order_id, v_order.inventory_revision, '{"status":"Cancelado"}'::jsonb);
  IF (SELECT stock FROM public.products WHERE id = v_prod_a) <> 10 THEN RAISE EXCEPTION 'Escenario 1: esperaba 10 al repetir cancelación'; END IF;

  v_order := public.update_order_atomic(v_order_id, v_order.inventory_revision, '{"status":"Pendiente"}'::jsonb);
  IF (SELECT stock FROM public.products WHERE id = v_prod_a) <> 7 THEN RAISE EXCEPTION 'Escenario 1: esperaba 7 tras reactivar'; END IF;

  SELECT array_agg(quantity_delta ORDER BY id ASC) INTO v_deltas
  FROM public.inventory_kardex
  WHERE product_id = v_prod_a AND movement_type <> 'SALDO_INICIAL';
  IF v_deltas IS DISTINCT FROM ARRAY[-2, -1, 3, -3] THEN
    RAISE EXCEPTION 'Escenario 1: deltas esperados {-2,-1,3,-3}, obtenidos %', v_deltas;
  END IF;

  -- ESCENARIO 2: 10 unidades -> reserva 3 -> compra 1 de reservadas -> libera 2 restantes (7, 7, 9)
  INSERT INTO public.layaways (code, customer_name, customer_email, status)
  VALUES (v_layaway_code, 'Anfitrion QA', 'anfitrion@example.invalid', 'active')
  RETURNING id INTO v_layaway_id;

  INSERT INTO public.layaway_items (layaway_id, product_id, quantity_reserved, quantity_bought)
  VALUES (v_layaway_id, v_prod_b, 3, 0);
  IF (SELECT stock FROM public.products WHERE id = v_prod_b) <> 7 THEN RAISE EXCEPTION 'Escenario 2: esperaba 7 tras reservar 3'; END IF;

  PERFORM public.create_order_atomic(jsonb_build_object(
    'items', jsonb_build_array(jsonb_build_object('id', v_prod_b, 'quantity', 1)),
    'customerName', 'Invitado QA',
    'customerEmail', 'invitado@example.invalid',
    'customerPhone', '99990002',
    'paymentMethod', v_pay_name,
    'delivery_type', 'party',
    'is_layaway_order', true,
    'layaway_id', v_layaway_id
  ));
  IF (SELECT stock FROM public.products WHERE id = v_prod_b) <> 7 THEN RAISE EXCEPTION 'Escenario 2: esperaba 7 tras comprar 1 reservada'; END IF;

  -- No debe haber movimiento inventado por comprar 1 unidad ya reservada
  SELECT count(*) INTO v_count FROM public.inventory_kardex WHERE product_id = v_prod_b AND movement_type <> 'SALDO_INICIAL';
  IF v_count <> 1 THEN RAISE EXCEPTION 'Escenario 2: no debe inventar movimiento al consumir reserva (count=%)', v_count; END IF;

  UPDATE public.layaways SET status = 'cancelled' WHERE id = v_layaway_id;
  IF (SELECT stock FROM public.products WHERE id = v_prod_b) <> 9 THEN RAISE EXCEPTION 'Escenario 2: esperaba 9 tras liberar 2'; END IF;

  -- Vencimiento sin compras y ajuste manual con motivo
  INSERT INTO public.layaways (code, customer_name, customer_email, status)
  VALUES (v_layaway_exp_code, 'Vencido QA', 'vencido@example.invalid', 'active')
  RETURNING id INTO v_layaway_exp_id;

  INSERT INTO public.layaway_items (layaway_id, product_id, quantity_reserved, quantity_bought)
  VALUES (v_layaway_exp_id, v_prod_d, 4, 0);
  IF (SELECT stock FROM public.products WHERE id = v_prod_d) <> 6 THEN RAISE EXCEPTION 'Vencimiento: esperaba 6 tras reservar 4'; END IF;

  UPDATE public.layaways SET status = 'expired' WHERE id = v_layaway_exp_id;
  IF (SELECT stock FROM public.products WHERE id = v_prod_d) <> 10 THEN RAISE EXCEPTION 'Vencimiento: esperaba 10 tras expirar'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.inventory_kardex WHERE product_id = v_prod_d AND movement_type = 'VENCIMIENTO_APARTADO' AND quantity_delta = 4) THEN
    RAISE EXCEPTION 'Falta movimiento VENCIMIENTO_APARTADO';
  END IF;

  -- Ajuste manual sin motivo debe fallar; con motivo debe funcionar
  BEGIN
    UPDATE public.products SET stock = 12 WHERE id = v_prod_d;
    RAISE EXCEPTION 'Ajuste manual directo sin motivo fue permitido';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Se requiere un motivo%' THEN RAISE; END IF;
  END;

  PERFORM public.adjust_product_stock_atomic(v_prod_d, 15, 'Conteo físico positivo', 'AJUSTE_MANUAL', NULL);
  IF (SELECT stock FROM public.products WHERE id = v_prod_d) <> 15 THEN RAISE EXCEPTION 'Ajuste manual con motivo falló'; END IF;

  -- Importación Excel y productos repetidos en pedido
  PERFORM public.adjust_product_stock_atomic(v_prod_d, 14, 'Importación masiva Excel', 'IMPORTACION_EXCEL', 'BATCH-QA-1');
  IF (SELECT stock FROM public.products WHERE id = v_prod_d) <> 14 THEN RAISE EXCEPTION 'Importación Excel falló'; END IF;

  -- Pedido con producto repetido (1 + 1 = 2)
  PERFORM public.create_order_atomic(jsonb_build_object(
    'items', jsonb_build_array(
      jsonb_build_object('id', v_prod_d, 'quantity', 1),
      jsonb_build_object('id', v_prod_d, 'quantity', 1)
    ),
    'customerName', 'Repetido QA',
    'customerEmail', 'rep@example.invalid',
    'customerPhone', '99990003',
    'paymentMethod', v_pay_name,
    'deliveryMethodId', v_del_id
  ));
  IF (SELECT stock FROM public.products WHERE id = v_prod_d) <> 12 THEN RAISE EXCEPTION 'Producto repetido: esperaba 12'; END IF;

  -- ESCENARIO 3: Pedido con 2 productos que falla en el segundo (C solo tiene 1 unidad, pide 2) -> sin cambios parciales
  BEGIN
    PERFORM public.create_order_atomic(jsonb_build_object(
      'items', jsonb_build_array(
        jsonb_build_object('id', v_prod_d, 'quantity', 2),
        jsonb_build_object('id', v_prod_c, 'quantity', 2)
      ),
      'customerName', 'Fallo Parcial QA',
      'customerEmail', 'fail@example.invalid',
      'customerPhone', '99990004',
      'paymentMethod', v_pay_name,
      'deliveryMethodId', v_del_id
    ));
    RAISE EXCEPTION 'Debió fallar por stock insuficiente en segundo producto';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'STOCK_INSUFICIENTE%' THEN RAISE; END IF;
  END;
  IF (SELECT stock FROM public.products WHERE id = v_prod_d) <> 12 THEN RAISE EXCEPTION 'Hubo descuento parcial en primer producto'; END IF;

  -- ESCENARIO 4: Conciliación, inmutabilidad y permisos
  v_recon := public.get_inventory_kardex_reconciliation('KDX-');
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_recon) el WHERE (el->>'is_reconciled')::boolean IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'Conciliación falló: %', v_recon;
  END IF;

  PERFORM public.create_kardex_cutoff(v_prod_a);

  -- Verificar que get_inventory_kardex_page NO expone datos de comprador
  v_page := public.get_inventory_kardex_page('KDX-A', 'ALL', NULL, NULL, NULL, 0, 25);
  IF v_page::text LIKE '%Comprador Ficticio%' OR v_page::text LIKE '%comprador@example.invalid%' THEN
    RAISE EXCEPTION 'Kardex expone PII de comprador';
  END IF;

  -- Inmutabilidad: UPDATE/DELETE directo en inventory_kardex debe fallar
  BEGIN
    UPDATE public.inventory_kardex SET reason = 'alterado' WHERE product_id = v_prod_a;
    RAISE EXCEPTION 'UPDATE en inventory_kardex permitido';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM public.inventory_kardex WHERE product_id = v_prod_a;
    RAISE EXCEPTION 'DELETE en inventory_kardex permitido';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- Lectura anónima o sin permiso de inventario debe fallar
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_emp_no_prod, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.get_inventory_kardex_page(NULL, 'ALL', NULL, NULL, NULL, 0, 10);
    RAISE EXCEPTION 'Usuario sin permiso de productos pudo leer Kardex';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;

  SET LOCAL ROLE anon;
  BEGIN
    PERFORM 1 FROM public.inventory_kardex LIMIT 1;
    RAISE EXCEPTION 'Anon pudo leer inventory_kardex';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;

  RAISE NOTICE 'KARDEX ACCEPTANCE: TODOS LOS ESCENARIOS APROBADOS';
END $kardex_test$;

ROLLBACK;
