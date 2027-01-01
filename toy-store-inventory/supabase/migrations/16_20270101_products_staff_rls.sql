-- Requiere la función de permisos de inventario de la migración 14.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
-- La vista del catálogo se ejecuta con permisos del propietario. Solo lectura.
REVOKE ALL ON public.products_public FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.products_public TO anon, authenticated;
REVOKE ALL ON public.products FROM PUBLIC, anon;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.products FROM authenticated;
-- Una política permisiva heredada no debe conceder acceso por sí sola.
DROP POLICY IF EXISTS products_inventory_guard ON public.products;
CREATE POLICY products_inventory_guard ON public.products AS RESTRICTIVE
  FOR ALL TO authenticated
  USING ((SELECT public.has_inventory_permission()))
  WITH CHECK ((SELECT public.has_inventory_permission()));
COMMIT;
