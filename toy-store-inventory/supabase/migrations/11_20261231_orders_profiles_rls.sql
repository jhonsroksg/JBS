-- P01/P02. La tienda crea pedidos mediante create_order_atomic, no por INSERT directo.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS orders_select_public ON public.orders;
DROP POLICY IF EXISTS orders_select_admin ON public.orders;
DROP POLICY IF EXISTS orders_update_admin ON public.orders;
DROP POLICY IF EXISTS orders_delete_admin ON public.orders;
DROP POLICY IF EXISTS "Staff con permiso pedidos puede gestionar pedidos" ON public.orders;
DROP POLICY IF EXISTS jbs_orders_staff ON public.orders;

DROP POLICY IF EXISTS "Admins can view all profiles" ON public.profiles;
DROP POLICY IF EXISTS "Admins pueden actualizar cualquier perfil" ON public.profiles;
DROP POLICY IF EXISTS "Admins pueden ver todos los perfiles" ON public.profiles;
DROP POLICY IF EXISTS "Los usuarios pueden actualizar su propio perfil" ON public.profiles;
DROP POLICY IF EXISTS "Los usuarios pueden ver su propio perfil" ON public.profiles;
DROP POLICY IF EXISTS jbs_profiles_read ON public.profiles;
DROP POLICY IF EXISTS jbs_profiles_update ON public.profiles;

-- Una política permisiva desconocida podría ampliar el acceso. Conservar todo si hay divergencias.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_policies WHERE schemaname = 'public'
             AND tablename IN ('orders', 'profiles')) THEN
    RAISE EXCEPTION 'Revisar políticas adicionales de orders/profiles antes de migrar';
  END IF;
END $$;

REVOKE ALL ON public.orders, public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE, DELETE ON public.orders TO authenticated;
GRANT SELECT, UPDATE (full_name, phone) ON public.profiles TO authenticated;

-- FOR ALL hereda USING como WITH CHECK. Sin GRANT INSERT, la creación sigue en la RPC.
CREATE POLICY jbs_orders_staff ON public.orders FOR ALL TO authenticated
USING (EXISTS (
  SELECT FROM public.user_roles AS staff
  WHERE staff.user_id = (SELECT auth.uid())
    AND (
      (staff.role = 'admin' AND (SELECT auth.jwt() ->> 'aal') = 'aal2')
      OR (staff.role IN ('empleado','vendedor','inventario','personalizado')
          AND COALESCE(staff.permissions @> '{"pedidos":true}'::jsonb,
                       staff.role IN ('empleado','vendedor')))
    )
));

-- Las políticas consultan user_roles mediante is_admin(uuid), nunca profiles.
CREATE POLICY jbs_profiles_read ON public.profiles FOR SELECT TO authenticated
USING (id = (SELECT auth.uid()) OR (
  (SELECT auth.jwt() ->> 'aal') = 'aal2' AND (SELECT public.is_admin(auth.uid()))
));
CREATE POLICY jbs_profiles_update ON public.profiles FOR UPDATE TO authenticated
USING (id = (SELECT auth.uid()) OR (
  (SELECT auth.jwt() ->> 'aal') = 'aal2' AND (SELECT public.is_admin(auth.uid()))
));
COMMIT;
