-- ============================================================================
-- ROLLBACK 14: DESACTIVAR TRIGGERS DE AUDITORÍA SIN DESTRUIR EVIDENCIA
-- FECHA: 2026-12-31
-- NOTA: Si se requiere reversión operativa sin perder evidencia ya registrada,
--       basta con eliminar los triggers y la RPC de consulta manteniendo la tabla
--       public.admin_audit_log intacta (o archivarla por separado).
-- ============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS trg_jbs_audit_products ON public.products;
DROP TRIGGER IF EXISTS trg_jbs_audit_user_roles ON public.user_roles;
DROP TRIGGER IF EXISTS trg_jbs_audit_orders ON public.orders;
DROP TRIGGER IF EXISTS trg_jbs_audit_order_statuses ON public.order_statuses;
DROP TRIGGER IF EXISTS trg_jbs_audit_store_info ON public.store_info;

DROP FUNCTION IF EXISTS public.jbs_audit_products_trigger();
DROP FUNCTION IF EXISTS public.jbs_audit_user_roles_trigger();
DROP FUNCTION IF EXISTS public.jbs_audit_orders_trigger();
DROP FUNCTION IF EXISTS public.jbs_audit_order_statuses_trigger();
DROP FUNCTION IF EXISTS public.jbs_audit_store_info_trigger();
DROP FUNCTION IF EXISTS public.get_admin_audit_log_page(TIMESTAMPTZ, TIMESTAMPTZ, UUID, TEXT, TEXT, TEXT, INTEGER, INTEGER);

-- Nota: Se conserva public.admin_audit_log y su trigger trg_admin_audit_immutable
-- para no destruir evidencia histórica durante una reversión.

NOTIFY pgrst, 'reload schema';
COMMIT;
