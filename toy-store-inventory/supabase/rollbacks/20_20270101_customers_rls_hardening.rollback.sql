-- ============================================================================
-- ROLLBACK MIGRACIÓN 20: ENDURECIMIENTO RLS EN public.customers
-- Reversión no destructiva: restaura la política previa de Migración 04 sin
-- eliminar datos de clientes ni pedidos.
-- ============================================================================

BEGIN;

DROP POLICY IF EXISTS jbs_customers_staff ON public.customers;

CREATE POLICY "Staff con permiso pedidos puede gestionar clientes"
ON public.customers FOR ALL
TO authenticated
USING (public.has_permission(auth.uid(), 'pedidos'))
WITH CHECK (public.has_permission(auth.uid(), 'pedidos'));

COMMIT;
