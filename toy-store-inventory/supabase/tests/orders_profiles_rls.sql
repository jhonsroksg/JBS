-- Solo en Supabase local de QA con datos ficticios y sin el webhook de pedidos.
-- Ejecución: psql -X -v ON_ERROR_STOP=1 -f orders_profiles_rls.sql
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_trigger WHERE tgrelid = 'public.orders'::regclass
             AND tgname = 'send-order-confirmation') THEN
    RAISE EXCEPTION 'Usar una base aislada sin el webhook de pedidos';
  END IF;
  IF NOT EXISTS (SELECT FROM public.orders) THEN
    RAISE EXCEPTION 'Se requiere al menos un pedido ficticio';
  END IF;
  IF has_table_privilege('anon','public.orders','SELECT') OR
     has_table_privilege('anon','public.profiles','SELECT') OR
     has_table_privilege('authenticated','public.orders','INSERT') OR
     has_column_privilege('authenticated','public.profiles','role','UPDATE') OR
     has_column_privilege('authenticated','public.profiles','email','UPDATE') THEN
    RAISE EXCEPTION 'Permisos directos excesivos';
  END IF;
END $$;

-- Datos exclusivos de la transacción. El trigger de Auth crea los perfiles.
CREATE TEMP TABLE qa_roles (id uuid DEFAULT gen_random_uuid(), staff_role text, pedidos boolean);
INSERT INTO qa_roles (staff_role, pedidos) VALUES
 ('cliente', false), ('inventario', false), ('empleado', false),
 ('vendedor', true), ('personalizado', true), ('admin', true);
INSERT INTO auth.users (id,email)
 SELECT id, id::text || '@example.invalid' FROM qa_roles;
INSERT INTO public.user_roles (user_id,email,role,permissions)
 SELECT id, id::text || '@example.invalid', staff_role, jsonb_build_object('pedidos', pedidos)
 FROM qa_roles WHERE staff_role <> 'cliente';

DO $$
DECLARE
  actor record;
  own_id uuid;
  fixture_order uuid := (SELECT id FROM public.orders LIMIT 1);
  affected integer;
  can_manage boolean;
  elevated boolean;
BEGIN
  FOR actor IN SELECT q.*, level FROM qa_roles q CROSS JOIN (VALUES ('aal1'),('aal2')) a(level)
      WHERE staff_role = 'admin' OR level = 'aal1'
  LOOP
    own_id := actor.id;
    elevated := actor.staff_role = 'admin' AND actor.level = 'aal2';
    can_manage := CASE WHEN actor.staff_role = 'admin' THEN elevated ELSE actor.pedidos END;
    PERFORM set_config('request.jwt.claims',jsonb_build_object(
       'sub',own_id,'role','authenticated','aal',actor.level)::text,true);
    SET LOCAL ROLE authenticated;
    IF (EXISTS (SELECT FROM public.orders WHERE id=fixture_order)) <> can_manage THEN
      RAISE EXCEPTION 'Lectura incorrecta de pedidos para %',actor.staff_role;
    END IF;
    BEGIN
      UPDATE public.orders SET status=status WHERE id=fixture_order;
      RAISE EXCEPTION 'UPDATE directo permitido para %',actor.staff_role;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      DELETE FROM public.orders WHERE id=fixture_order;
      RAISE EXCEPTION 'DELETE directo permitido para %',actor.staff_role;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      PERFORM public.trash_order_atomic(fixture_order, NULL, 'archive');
      RAISE EXCEPTION 'Se aceptó una revisión nula';
    EXCEPTION
      WHEN insufficient_privilege THEN IF can_manage THEN RAISE; END IF;
      WHEN raise_exception THEN
        IF NOT can_manage OR SQLERRM NOT LIKE 'El pedido cambió%' THEN RAISE; END IF;
    END;
    BEGIN
      INSERT INTO public.order_statuses(name) VALUES ('QA-' || own_id::text);
      IF NOT elevated THEN RAISE EXCEPTION 'Gestión de estados sin MFA administrativo'; END IF;
    EXCEPTION WHEN insufficient_privilege THEN IF elevated THEN RAISE; END IF;
    END;
    IF NOT EXISTS (SELECT FROM public.profiles WHERE id=own_id)
       OR (EXISTS (SELECT FROM public.profiles WHERE id<>own_id)) <> elevated THEN
      RAISE EXCEPTION 'Lectura incorrecta de perfiles para %',actor.staff_role;
    END IF;
    UPDATE public.profiles SET full_name='Ejemplo', phone='00000000' WHERE id=own_id;
    GET DIAGNOSTICS affected = ROW_COUNT;
    IF affected <> 1 THEN RAISE EXCEPTION 'No se pudo editar perfil propio'; END IF;
    UPDATE public.profiles SET full_name=full_name WHERE id<>own_id;
    GET DIAGNOSTICS affected = ROW_COUNT;
    IF (affected>0) <> elevated THEN RAISE EXCEPTION 'Edición de otros perfiles incorrecta'; END IF;
    RESET ROLE;
    RAISE NOTICE 'OK % %',actor.staff_role,actor.level;
  END LOOP;
END $$;
ROLLBACK;
