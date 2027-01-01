-- ============================================================================
-- ROLLBACK 14: REVERTIR KARDEX DE INVENTARIO
-- FECHA: 2026-12-31
-- ============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS jbs_products_kardex_audit ON public.products;
DROP TRIGGER IF EXISTS trg_kardex_immutable ON public.inventory_kardex;

DROP FUNCTION IF EXISTS public.jbs_products_kardex_audit();
DROP FUNCTION IF EXISTS public.jbs_prevent_kardex_mutation();
DROP FUNCTION IF EXISTS public.init_kardex_opening_balances();
DROP FUNCTION IF EXISTS public.create_kardex_cutoff(UUID);
DROP FUNCTION IF EXISTS public.adjust_product_stock_atomic(UUID, INTEGER, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.get_inventory_kardex_page(TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, INTEGER);
DROP FUNCTION IF EXISTS public.get_inventory_kardex_reconciliation(TEXT);

DROP TABLE IF EXISTS public.inventory_kardex_cutoffs;
DROP TABLE IF EXISTS public.inventory_kardex;

DROP FUNCTION IF EXISTS public.has_inventory_permission();

NOTIFY pgrst, 'reload schema';
COMMIT;
