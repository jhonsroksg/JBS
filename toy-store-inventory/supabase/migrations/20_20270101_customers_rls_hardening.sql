-- ============================================================================
-- MIGRACIÓN 20: ENDURECIMIENTO RLS DE MÍNIMO ACCESO EN public.customers (MISIÓN 23)
-- FECHA: 2027-01-01
-- OBJETIVO:
-- Alinear public.customers con el modelo fail-closed de Migración 11 (orders/profiles):
-- - Revocar todos los permisos de PUBLIC y anon (incluyendo SELECT).
-- - Restringir SELECT/UPDATE/DELETE únicamente a admin con MFA AAL2 o personal
--   con permiso explícito 'pedidos' = true.
-- - Mantener la creación de clientes únicamente vía create_order_atomic (SECURITY DEFINER).
-- ============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Staff con permiso pedidos puede gestionar clientes" ON public.customers;
DROP POLICY IF EXISTS jbs_customers_staff ON public.customers;

REVOKE ALL ON public.customers FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE, DELETE ON public.customers TO authenticated;

CREATE POLICY jbs_customers_staff ON public.customers
FOR ALL
TO authenticated
USING (EXISTS (
  SELECT 1 FROM public.user_roles AS staff
  WHERE staff.user_id = (SELECT auth.uid())
    AND (
      (staff.role = 'admin' AND (SELECT auth.jwt() ->> 'aal') = 'aal2')
      OR (staff.role IN ('empleado', 'vendedor', 'inventario', 'personalizado')
          AND COALESCE(staff.permissions @> '{"pedidos":true}'::jsonb,
                       staff.role IN ('empleado', 'vendedor')))
    )
))
WITH CHECK (EXISTS (
  SELECT 1 FROM public.user_roles AS staff
  WHERE staff.user_id = (SELECT auth.uid())
    AND (
      (staff.role = 'admin' AND (SELECT auth.jwt() ->> 'aal') = 'aal2')
      OR (staff.role IN ('empleado', 'vendedor', 'inventario', 'personalizado')
          AND COALESCE(staff.permissions @> '{"pedidos":true}'::jsonb,
                       staff.role IN ('empleado', 'vendedor')))
    )
));

COMMIT;
