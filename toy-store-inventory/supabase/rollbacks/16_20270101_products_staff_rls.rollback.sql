-- Contención temporal en caso de fallo de la política 16.
-- El catálogo y las RPC de pedidos siguen disponibles. Se suspenden los
-- accesos directos a la tabla privada hasta reaplicar la migración 16.
-- Nunca restituir los permisos abiertos de la versión anterior.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS products_inventory_guard ON public.products;
CREATE POLICY products_inventory_guard ON public.products AS RESTRICTIVE
  FOR ALL TO authenticated USING (false) WITH CHECK (false);
REVOKE ALL ON public.products FROM PUBLIC, anon;
REVOKE ALL ON public.products_public FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.products_public TO anon, authenticated;
COMMIT;
