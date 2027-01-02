-- ============================================================================
-- ROLLBACK MIGRACIÓN 19: COSTO HISTÓRICO DE VENTAS Y MÉTRICAS DE RENTABILIDAD
-- Reversión no destructiva: elimina trigger y RPC de métricas, conserva la
-- tabla order_item_costs y la columna returned_amount para preservar historial.
-- ============================================================================

BEGIN;

DROP TRIGGER IF EXISTS trg_capture_order_item_costs ON public.orders;
DROP FUNCTION IF EXISTS public.capture_order_item_costs_on_insert();
DROP FUNCTION IF EXISTS public.get_sales_profitability_metrics(TIMESTAMPTZ, TIMESTAMPTZ);

COMMIT;
