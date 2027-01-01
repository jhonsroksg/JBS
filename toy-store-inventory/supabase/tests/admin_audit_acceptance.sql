-- Pruebas de aceptación Misión 03 · Auditoría de acciones administrativas
-- Ejecutar en copia aislada tras aplicar 15_20261231_admin_audit_log.sql
-- psql -X -v ON_ERROR_STOP=1 -f admin_audit_acceptance.sql

BEGIN;

DO $audit_test$
DECLARE
  v_admin UUID := gen_random_uuid();
  v_cliente UUID := gen_random_uuid();
  v_vendedor UUID := gen_random_uuid();
  v_inventario UUID := gen_random_uuid();
  v_target_user UUID := gen_random_uuid();
  v_prod_id UUID := gen_random_uuid();
  v_del_id UUID := gen_random_uuid();
  v_pay_name TEXT := 'QA-AUDIT-' || left(v_admin::text, 8);
  v_order_json JSONB;
  v_order_id UUID;
  v_order public.orders;
  v_page JSONB;
  v_role_row_id UUID;
  v_cnt INTEGER;
  v_actor RECORD;
BEGIN
  IF EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.orders'::regclass AND tgname='send-order-confirmation') THEN
    RAISE EXCEPTION 'Usar copia aislada sin webhooks';
  END IF;

  INSERT INTO auth.users (id, email) VALUES
    (v_admin, v_admin::text || '@example.invalid'),
    (v_cliente, v_cliente::text || '@example.invalid'),
    (v_vendedor, v_vendedor::text || '@example.invalid'),
    (v_inventario, v_inventario::text || '@example.invalid'),
    (v_target_user, v_target_user::text || '@example.invalid');

  INSERT INTO public.user_roles (user_id, email, role, permissions) VALUES
    (v_admin, v_admin::text || '@example.invalid', 'admin', '{"pedidos":true,"productos":true,"configuracion":true}'::jsonb),
    (v_vendedor, v_vendedor::text || '@example.invalid', 'vendedor', '{"pedidos":true,"productos":false}'::jsonb),
    (v_inventario, v_inventario::text || '@example.invalid', 'inventario', '{"pedidos":false,"productos":true}'::jsonb);

  INSERT INTO public.payment_methods (name) VALUES (v_pay_name);
  INSERT INTO public.delivery_methods (id, name, cost) VALUES (v_del_id, v_pay_name, 50);

  -- Simular administrador autenticado con MFA verificado (aal2)
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text, true);

  -- 1. Crear producto y editar precio
  INSERT INTO public.products (id, sku, name, stock, "sellingPrice", "costPrice")
  VALUES (v_prod_id, 'AUD-001', 'Juguete Audit QA', 10, 200, 100);

  UPDATE public.products SET "sellingPrice" = 250 WHERE id = v_prod_id;

  SELECT count(*) INTO v_cnt FROM public.admin_audit_log
  WHERE entity_type = 'product' AND entity_id = v_prod_id::text AND action = 'PRICE_CHANGE'
    AND outcome = 'CONFIRMED' AND actor_id = v_admin AND actor_role = 'admin' AND actor_aal = 'aal2';
  IF v_cnt <> 1 THEN RAISE EXCEPTION 'Falta registro PRICE_CHANGE confirmado'; END IF;

  -- 2. Cambio de permisos en user_roles (verificando ausencia de email en after_data)
  INSERT INTO public.user_roles (user_id, email, role, permissions)
  VALUES (v_target_user, 'secreto-correo@example.invalid', 'vendedor', '{"pedidos":true,"productos":false}'::jsonb)
  RETURNING id INTO v_role_row_id;

  UPDATE public.user_roles SET role = 'inventario', permissions = '{"pedidos":false,"productos":true}'::jsonb
  WHERE id = v_role_row_id;

  IF EXISTS (
    SELECT 1 FROM public.admin_audit_log
    WHERE entity_type = 'user_role' AND entity_id = v_role_row_id::text
      AND (after_data::text LIKE '%secreto-correo@example.invalid%' OR after_data ? 'email')
  ) THEN
    RAISE EXCEPTION 'Auditoría de user_roles filtró email';
  END IF;

  -- 3. Pedido: crear (con PII ficticia y marcadores de secreto), editar guía/logística, cancelar, archivar y purgar
  v_order_json := public.create_order_atomic(jsonb_build_object(
    'items', jsonb_build_array(jsonb_build_object('id', v_prod_id, 'quantity', 1)),
    'customerName', 'MARCADOR_PII_NOMBRE',
    'customerEmail', 'marcador_pii@example.invalid',
    'customerPhone', '99887766',
    'customerAddress', 'MARCADOR_DIRECCION_SECRETA',
    'paymentMethod', v_pay_name,
    'deliveryMethodId', v_del_id
  ));
  v_order_id := (v_order_json->>'id')::uuid;

  v_order := public.update_order_atomic(v_order_id, 0, jsonb_build_object(
    'shippingCompany', 'CargoQA',
    'trackingNumber', 'TRK-QA-12345'
  ));
  IF NOT EXISTS (
    SELECT 1 FROM public.admin_audit_log
    WHERE entity_type = 'order' AND entity_id = v_order_id::text AND action = 'ORDER_LOGISTICS_UPDATE'
  ) THEN
    RAISE EXCEPTION 'Falta registro ORDER_LOGISTICS_UPDATE';
  END IF;

  -- Cancelar pedido
  v_order := public.update_order_atomic(v_order_id, v_order.inventory_revision, '{"status":"Cancelado"}'::jsonb);
  IF NOT EXISTS (
    SELECT 1 FROM public.admin_audit_log
    WHERE entity_type = 'order' AND entity_id = v_order_id::text AND action = 'ORDER_CANCEL'
  ) THEN
    RAISE EXCEPTION 'Falta registro ORDER_CANCEL';
  END IF;

  -- Edición simultánea con revisión obsoleta debe fallar (no quedar confirmada)
  BEGIN
    PERFORM public.update_order_atomic(v_order_id, 0, '{"shippingCompany":"Intruso"}'::jsonb);
    RAISE EXCEPTION 'Debió fallar por revisión obsoleta';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'El pedido cambió%' THEN RAISE; END IF;
  END;

  IF EXISTS (
    SELECT 1 FROM public.admin_audit_log
    WHERE entity_type = 'order' AND entity_id = v_order_id::text AND after_data->>'shippingCompany' = 'Intruso'
  ) THEN
    RAISE EXCEPTION 'Operación fallida por conflicto quedó registrada como confirmada';
  END IF;

  -- Archivar y purgar (eliminación definitiva) -> evidencia debe sobrevivir al borrado
  PERFORM public.trash_order_atomic(v_order_id, v_order.inventory_revision, 'archive');
  PERFORM public.trash_order_atomic(v_order_id, v_order.inventory_revision + 1, 'purge');

  -- Eliminar producto -> evidencia debe sobrevivir al borrado
  DELETE FROM public.products WHERE id = v_prod_id;

  IF NOT EXISTS (
    SELECT 1 FROM public.admin_audit_log WHERE entity_type = 'order' AND entity_id = v_order_id::text AND action = 'ORDER_ARCHIVE'
  ) OR NOT EXISTS (
    SELECT 1 FROM public.admin_audit_log WHERE entity_type = 'order' AND entity_id = v_order_id::text AND action = 'ORDER_PURGE'
  ) OR NOT EXISTS (
    SELECT 1 FROM public.admin_audit_log WHERE entity_type = 'product' AND entity_id = v_prod_id::text AND action = 'PRODUCT_DELETE'
  ) THEN
    RAISE EXCEPTION 'La evidencia no sobrevivió al archivo/borrado definitivo';
  END IF;

  -- 4. Verificar ausencia total de marcadores de PII o secretos en registros y respuestas
  v_page := public.get_admin_audit_log_page(NULL, NULL, NULL, 'ALL', 'ALL', 'ALL', 0, 100);
  IF v_page::text LIKE '%MARCADOR_PII_NOMBRE%'
     OR v_page::text LIKE '%marcador_pii@example.invalid%'
     OR v_page::text LIKE '%99887766%'
     OR v_page::text LIKE '%MARCADOR_DIRECCION_SECRETA%' THEN
    RAISE EXCEPTION 'Respuesta de auditoría contiene marcadores PII prohibidos';
  END IF;

  -- 5. Control de acceso por rol: visitante anon, cliente, vendedor, inventario, admin sin MFA (aal1), admin con MFA (aal2)
  SET LOCAL ROLE anon;
  BEGIN
    PERFORM 1 FROM public.admin_audit_log LIMIT 1;
    RAISE EXCEPTION 'Anon pudo consultar admin_audit_log';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;

  FOR v_actor IN
    SELECT * FROM (VALUES
      ('cliente', v_cliente, 'aal1', false),
      ('vendedor', v_vendedor, 'aal1', false),
      ('inventario', v_inventario, 'aal1', false),
      ('admin_aal1', v_admin, 'aal1', false),
      ('admin_aal2', v_admin, 'aal2', true)
    ) AS t(label, uid, aal, allowed)
  LOOP
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_actor.uid, 'role', 'authenticated', 'aal', v_actor.aal)::text, true);
    SET LOCAL ROLE authenticated;

    -- Nadie puede editar o borrar la bitácora desde el cliente
    BEGIN
      INSERT INTO public.admin_audit_log (entity_type, entity_id, action) VALUES ('product', 'fake', 'FAKE');
      RAISE EXCEPTION 'Cliente pudo insertar en admin_audit_log';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    BEGIN
      PERFORM public.get_admin_audit_log_page(NULL, NULL, NULL, 'ALL', 'ALL', 'ALL', 0, 10);
      IF NOT v_actor.allowed THEN
        RAISE EXCEPTION 'Rol % (%) pudo consultar auditoría sin autorización', v_actor.label, v_actor.aal;
      END IF;
    EXCEPTION WHEN insufficient_privilege THEN
      IF v_actor.allowed THEN RAISE; END IF;
    END;

    RESET ROLE;
  END LOOP;

  RAISE NOTICE 'ADMIN AUDIT ACCEPTANCE: TODOS LOS ESCENARIOS APROBADOS';
END $audit_test$;

ROLLBACK;
