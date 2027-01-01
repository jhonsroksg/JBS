-- ============================================================================
-- ROLLBACK 14: REVERTIR KARDEX DE INVENTARIO SIN DESTRUIR HISTORIAL
-- FECHA: 2027-01-01
-- NOTA:
--   1. Desactiva el trigger de auditoría en products y las RPCs operativas de Kardex.
--   2. Conserva intactas public.inventory_kardex, public.inventory_kardex_cutoffs,
--      trg_kardex_immutable, jbs_prevent_kardex_mutation() y has_inventory_permission()
--      para no destruir movimientos históricos ni romper políticas RLS de solo lectura.
--   3. Restaura íntegramente las 6 funciones de pedidos/apartados a su definición
--      y permisos exactos previos a la migración 14.
-- ============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS jbs_products_kardex_audit ON public.products;
DROP FUNCTION IF EXISTS public.jbs_products_kardex_audit();
DROP FUNCTION IF EXISTS public.init_kardex_opening_balances();
DROP FUNCTION IF EXISTS public.create_kardex_cutoff(UUID);
DROP FUNCTION IF EXISTS public.adjust_product_stock_atomic(UUID, INTEGER, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.get_inventory_kardex_page(TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, INTEGER);
DROP FUNCTION IF EXISTS public.get_inventory_kardex_reconciliation(TEXT);

-- Restauración íntegra de las 6 funciones previas a la migración 14

-- Restauración exacta de permisos (ACL) previos a la migración 14
REVOKE ALL ON FUNCTION public.create_order_atomic(jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_order_atomic(jsonb) TO postgres;
GRANT EXECUTE ON FUNCTION public.create_order_atomic(jsonb) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.update_order_atomic(uuid, integer, jsonb) FROM PUBLIC, anon;
GRANT ALL ON FUNCTION public.update_order_atomic(uuid, integer, jsonb) TO postgres;
GRANT EXECUTE ON FUNCTION public.update_order_atomic(uuid, integer, jsonb) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.reserve_product_stock() FROM PUBLIC;
GRANT ALL ON FUNCTION public.reserve_product_stock() TO postgres;
GRANT EXECUTE ON FUNCTION public.reserve_product_stock() TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.return_product_stock_on_delete() FROM PUBLIC;
GRANT ALL ON FUNCTION public.return_product_stock_on_delete() TO postgres;
GRANT EXECUTE ON FUNCTION public.return_product_stock_on_delete() TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.handle_layaway_status_update() FROM PUBLIC;
GRANT ALL ON FUNCTION public.handle_layaway_status_update() TO postgres;
GRANT EXECUTE ON FUNCTION public.handle_layaway_status_update() TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.update_product_stock_on_layaway_item_update() FROM PUBLIC;
GRANT ALL ON FUNCTION public.update_product_stock_on_layaway_item_update() TO postgres;
GRANT EXECUTE ON FUNCTION public.update_product_stock_on_layaway_item_update() TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
