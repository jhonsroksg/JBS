-- ============================================================================
-- ROLLBACK 15: DESACTIVAR TRIGGERS DE AUDITORÍA SIN DESTRUIR EVIDENCIA
-- FECHA: 2027-01-01
-- NOTA DE SEGURIDAD Y EVIDENCIA:
--   1. Desactiva los triggers de captura y la RPC de consulta paginada.
--   2. Conserva intacta la tabla public.admin_audit_log y sus evidencias históricas.
--   3. Permanecen activas únicamente:
--      - public.jbs_prevent_admin_audit_mutation() y trigger trg_admin_audit_immutable
--        (garantizan inmutabilidad de la evidencia preservada).
--      - public.is_mfa_admin() y política RLS jbs_admin_audit_select
--        (restringen lectura directa únicamente a administradores con MFA AAL2).
--   4. No se conceden permisos adicionales a anon, authenticated ni service_role.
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
DROP FUNCTION IF EXISTS public.jbs_write_admin_audit(TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, TEXT);
DROP FUNCTION IF EXISTS public.jbs_audit_filter_fields(TEXT, JSONB);
DROP FUNCTION IF EXISTS public.get_admin_audit_log_page(TIMESTAMPTZ, TIMESTAMPTZ, UUID, TEXT, TEXT, TEXT, INTEGER, INTEGER);

NOTIFY pgrst, 'reload schema';
COMMIT;
