-- ============================================================================
-- MIGRACIÓN 14: AUDITORÍA DE ACCIONES ADMINISTRATIVAS (INMUTABLE Y SIN PII)
-- FECHA: 2026-12-31
-- OBJETIVO:
-- 1. Registrar en servidor toda operación administrativa confirmada sobre precios,
--    ajustes de stock, permisos/roles, estados, logística, cancelaciones,
--    reactivación, archivo y borrado definitivo.
-- 2. Obtener identidad (auth.uid(), rol, AAL) y marca de tiempo exclusivamente
--    en servidor, conservando evidencia tras el borrado de la entidad.
-- 3. Aplicar lista blanca estricta de campos (excluyendo PII, contraseñas,
--    claves, tokens y cuerpos completos de pedidos).
-- 4. Restringir consulta paginada exclusivamente a administradores con MFA (AAL2).
-- ============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Tabla de auditoría administrativa (sin FK CASCADE para preservar evidencia)
CREATE TABLE IF NOT EXISTS public.admin_audit_log (
  id BIGSERIAL PRIMARY KEY,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  actor_id UUID,
  actor_role TEXT,
  actor_aal TEXT,
  entity_type TEXT NOT NULL CHECK (entity_type IN (
    'product', 'user_role', 'order', 'order_status', 'store_info', 'layaway'
  )),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL DEFAULT 'CONFIRMED' CHECK (outcome IN ('CONFIRMED', 'REJECTED')),
  before_data JSONB,
  after_data JSONB,
  correlation_id TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  kardex_ref_type TEXT,
  kardex_ref_id TEXT,
  rejection_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_occurred ON public.admin_audit_log (occurred_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_actor ON public.admin_audit_log (actor_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_action ON public.admin_audit_log (action, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_entity ON public.admin_audit_log (entity_type, entity_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_outcome ON public.admin_audit_log (outcome, occurred_at DESC);

-- 2. Helper estricto: solo administrador con MFA verificado (AAL2)
CREATE OR REPLACE FUNCTION public.is_mfa_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE((auth.jwt() ->> 'aal') = 'aal2', false)
    AND EXISTS (
      SELECT 1 FROM public.user_roles r
      WHERE r.user_id = auth.uid() AND r.role = 'admin'
    );
$$;

REVOKE ALL ON FUNCTION public.is_mfa_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_mfa_admin() TO authenticated;

-- 3. RLS y permisos estrictos (sin escritura desde clientes)
ALTER TABLE public.admin_audit_log ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.admin_audit_log FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.admin_audit_log_id_seq FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.admin_audit_log TO authenticated;

DROP POLICY IF EXISTS jbs_admin_audit_select ON public.admin_audit_log;
CREATE POLICY jbs_admin_audit_select ON public.admin_audit_log
  FOR SELECT TO authenticated
  USING (public.is_mfa_admin());

-- 4. Inmutabilidad: prohíbe UPDATE y DELETE en la bitácora
CREATE OR REPLACE FUNCTION public.jbs_prevent_admin_audit_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'La bitácora de auditoría administrativa es inmutable.' USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_audit_immutable ON public.admin_audit_log;
CREATE TRIGGER trg_admin_audit_immutable
  BEFORE UPDATE OR DELETE ON public.admin_audit_log
  FOR EACH ROW EXECUTE FUNCTION public.jbs_prevent_admin_audit_mutation();

-- 5. Lista blanca de campos y defensa contra filtración de secretos/PII
CREATE OR REPLACE FUNCTION public.jbs_audit_filter_fields(p_entity_type TEXT, p_row JSONB)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog
AS $$
DECLARE
  v_allowed TEXT[];
  v_out JSONB := '{}'::jsonb;
  v_key TEXT;
BEGIN
  IF p_row IS NULL OR jsonb_typeof(p_row) <> 'object' THEN
    RETURN NULL;
  END IF;

  CASE p_entity_type
    WHEN 'product' THEN
      v_allowed := ARRAY['id', 'sku', 'name', 'sellingPrice', 'discountPrice', 'costPrice', 'stock', 'minStock', 'isHidden', 'section', 'categoryId'];
    WHEN 'user_role' THEN
      v_allowed := ARRAY['id', 'user_id', 'role', 'permissions'];
    WHEN 'order' THEN
      v_allowed := ARRAY[
        'id', 'order_id_custom', 'order_number', 'status', 'subtotal',
        'discountAmount', 'adminDiscountValue', 'adminDiscountType',
        'deliveryCost', 'total', 'paymentMethod', 'deliveryMethodId',
        'shippingCompany', 'trackingNumber', 'isDeleted', 'cancelledAt',
        'inventory_revision', 'layaway_id'
      ];
    WHEN 'order_status' THEN
      v_allowed := ARRAY['id', 'name', 'is_active', 'sort_order'];
    WHEN 'store_info' THEN
      v_allowed := ARRAY['id', 'name', 'welcomeMessage'];
    WHEN 'layaway' THEN
      v_allowed := ARRAY['id', 'code', 'status', 'expires_at'];
    ELSE
      RETURN '{}'::jsonb;
  END CASE;

  FOREACH v_key IN ARRAY v_allowed LOOP
    IF p_row ? v_key THEN
      -- Defensa adicional: nunca copiar claves sensibles ni PII aunque estuvieran en el nombre
      IF v_key ~* '(password|secret|token|key|email|phone|address|customerName|totp|cvv)' THEN
        CONTINUE;
      END IF;
      v_out := v_out || jsonb_build_object(v_key, p_row -> v_key);
    END IF;
  END LOOP;

  RETURN v_out;
END;
$$;

-- 6. Helper interno para insertar evento confirmado desde triggers
CREATE OR REPLACE FUNCTION public.jbs_write_admin_audit(
  p_entity_type TEXT,
  p_entity_id TEXT,
  p_action TEXT,
  p_before JSONB,
  p_after JSONB,
  p_kardex_ref_type TEXT DEFAULT NULL,
  p_kardex_ref_id TEXT DEFAULT NULL
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_actor_id UUID := auth.uid();
  v_actor_role TEXT;
  v_actor_aal TEXT := NULLIF(auth.jwt() ->> 'aal', '');
BEGIN
  IF v_actor_id IS NOT NULL THEN
    SELECT role INTO v_actor_role FROM public.user_roles WHERE user_id = v_actor_id LIMIT 1;
  END IF;

  INSERT INTO public.admin_audit_log (
    actor_id, actor_role, actor_aal,
    entity_type, entity_id, action, outcome,
    before_data, after_data,
    kardex_ref_type, kardex_ref_id
  ) VALUES (
    v_actor_id,
    COALESCE(v_actor_role, CASE WHEN v_actor_id IS NULL THEN 'system' ELSE 'authenticated' END),
    v_actor_aal,
    p_entity_type,
    p_entity_id,
    p_action,
    'CONFIRMED',
    public.jbs_audit_filter_fields(p_entity_type, p_before),
    public.jbs_audit_filter_fields(p_entity_type, p_after),
    p_kardex_ref_type,
    p_kardex_ref_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.jbs_write_admin_audit(TEXT, TEXT, TEXT, JSONB, JSONB, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- 7. Triggers de auditoría por entidad (solo acciones administrativas o relevantes)

-- 7a. Productos (precios, ajustes de stock, creación, edición, borrado)
CREATE OR REPLACE FUNCTION public.jbs_audit_products_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_action TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.jbs_write_admin_audit(
      'product', NEW.id::text, 'PRODUCT_CREATE', NULL, to_jsonb(NEW), 'product', NEW.id::text
    );
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    PERFORM public.jbs_write_admin_audit(
      'product', OLD.id::text, 'PRODUCT_DELETE', to_jsonb(OLD), NULL, 'product', OLD.id::text
    );
    RETURN OLD;
  END IF;

  -- UPDATE: ignorar cambios de stock hechos por ventas públicas anónimas (esos pertenecen al Kardex/venta)
  IF auth.uid() IS NULL AND current_setting('jbs.in_atomic_order', true) = 'true' THEN
    RETURN NEW;
  END IF;

  IF NEW."sellingPrice" IS DISTINCT FROM OLD."sellingPrice"
     OR NEW."discountPrice" IS DISTINCT FROM OLD."discountPrice"
     OR NEW."costPrice" IS DISTINCT FROM OLD."costPrice" THEN
    v_action := 'PRICE_CHANGE';
  ELSIF NEW.stock IS DISTINCT FROM OLD.stock THEN
    v_action := 'STOCK_ADJUSTMENT';
  ELSE
    v_action := 'PRODUCT_UPDATE';
  END IF;

  IF to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
    PERFORM public.jbs_write_admin_audit(
      'product', NEW.id::text, v_action, to_jsonb(OLD), to_jsonb(NEW), 'product', NEW.id::text
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_jbs_audit_products ON public.products;
CREATE TRIGGER trg_jbs_audit_products
  AFTER INSERT OR UPDATE OR DELETE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.jbs_audit_products_trigger();

-- 7b. Roles y permisos (user_roles)
CREATE OR REPLACE FUNCTION public.jbs_audit_user_roles_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.jbs_write_admin_audit('user_role', NEW.id::text, 'ROLE_CREATE', NULL, to_jsonb(NEW));
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
      PERFORM public.jbs_write_admin_audit('user_role', NEW.id::text, 'ROLE_CHANGE', to_jsonb(OLD), to_jsonb(NEW));
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM public.jbs_write_admin_audit('user_role', OLD.id::text, 'ROLE_DELETE', to_jsonb(OLD), NULL);
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_jbs_audit_user_roles ON public.user_roles;
CREATE TRIGGER trg_jbs_audit_user_roles
  AFTER INSERT OR UPDATE OR DELETE ON public.user_roles
  FOR EACH ROW EXECUTE FUNCTION public.jbs_audit_user_roles_trigger();

-- 7c. Pedidos (cancelación, reactivación, archivo, borrado definitivo, logística, estados, edición)
CREATE OR REPLACE FUNCTION public.jbs_audit_orders_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_action TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.jbs_write_admin_audit(
      'order', OLD.id::text, 'ORDER_PURGE', to_jsonb(OLD), NULL, 'order', OLD.id::text
    );
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD."isDeleted" IS NOT TRUE AND NEW."isDeleted" IS TRUE THEN
      v_action := 'ORDER_ARCHIVE';
    ELSIF OLD.status IS DISTINCT FROM 'Cancelado' AND NEW.status = 'Cancelado' THEN
      v_action := 'ORDER_CANCEL';
    ELSIF OLD.status = 'Cancelado' AND NEW.status IS DISTINCT FROM 'Cancelado' THEN
      v_action := 'ORDER_REACTIVATE';
    ELSIF NEW."shippingCompany" IS DISTINCT FROM OLD."shippingCompany"
       OR NEW."trackingNumber" IS DISTINCT FROM OLD."trackingNumber"
       OR NEW."deliveryMethodId" IS DISTINCT FROM OLD."deliveryMethodId" THEN
      v_action := 'ORDER_LOGISTICS_UPDATE';
    ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
      v_action := 'ORDER_STATUS_CHANGE';
    ELSE
      v_action := 'ORDER_UPDATE';
    END IF;

    PERFORM public.jbs_write_admin_audit(
      'order', NEW.id::text, v_action, to_jsonb(OLD), to_jsonb(NEW), 'order', NEW.id::text
    );
    RETURN NEW;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_jbs_audit_orders ON public.orders;
CREATE TRIGGER trg_jbs_audit_orders
  AFTER UPDATE OR DELETE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.jbs_audit_orders_trigger();

-- 7d. Catálogo de estados de pedido (order_statuses)
CREATE OR REPLACE FUNCTION public.jbs_audit_order_statuses_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.jbs_write_admin_audit('order_status', NEW.id::text, 'ORDER_STATUS_CREATE', NULL, to_jsonb(NEW));
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    PERFORM public.jbs_write_admin_audit('order_status', NEW.id::text, 'ORDER_STATUS_UPDATE', to_jsonb(OLD), to_jsonb(NEW));
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM public.jbs_write_admin_audit('order_status', OLD.id::text, 'ORDER_STATUS_DELETE', to_jsonb(OLD), NULL);
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_jbs_audit_order_statuses ON public.order_statuses;
CREATE TRIGGER trg_jbs_audit_order_statuses
  AFTER INSERT OR UPDATE OR DELETE ON public.order_statuses
  FOR EACH ROW EXECUTE FUNCTION public.jbs_audit_order_statuses_trigger();

-- 7e. Configuración de tienda (store_info)
CREATE OR REPLACE FUNCTION public.jbs_audit_store_info_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
    PERFORM public.jbs_write_admin_audit('store_info', NEW.id::text, 'SETTINGS_UPDATE', to_jsonb(OLD), to_jsonb(NEW));
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_jbs_audit_store_info ON public.store_info;
CREATE TRIGGER trg_jbs_audit_store_info
  AFTER UPDATE ON public.store_info
  FOR EACH ROW EXECUTE FUNCTION public.jbs_audit_store_info_trigger();

-- 8. Consulta paginada en servidor (exclusiva para administradores con MFA AAL2)
CREATE OR REPLACE FUNCTION public.get_admin_audit_log_page(
  p_date_from TIMESTAMPTZ DEFAULT NULL,
  p_date_to TIMESTAMPTZ DEFAULT NULL,
  p_actor_id UUID DEFAULT NULL,
  p_action TEXT DEFAULT NULL,
  p_entity_type TEXT DEFAULT NULL,
  p_outcome TEXT DEFAULT NULL,
  p_page INTEGER DEFAULT 0,
  p_limit INTEGER DEFAULT 25
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 25), 1), 200);
  v_offset INTEGER := GREATEST(COALESCE(p_page, 0), 0) * v_limit;
  v_action TEXT := NULLIF(BTRIM(COALESCE(p_action, '')), '');
  v_entity TEXT := NULLIF(BTRIM(COALESCE(p_entity_type, '')), '');
  v_outcome TEXT := NULLIF(BTRIM(COALESCE(p_outcome, '')), '');
  v_total BIGINT;
  v_rows JSONB;
BEGIN
  IF NOT public.is_mfa_admin() THEN
    RAISE EXCEPTION 'Acceso denegado: se requiere administrador con MFA verificado (AAL2).' USING ERRCODE = '42501';
  END IF;

  SELECT COUNT(*) INTO v_total
  FROM public.admin_audit_log a
  WHERE (p_date_from IS NULL OR a.occurred_at >= p_date_from)
    AND (p_date_to IS NULL OR a.occurred_at <= p_date_to)
    AND (p_actor_id IS NULL OR a.actor_id = p_actor_id)
    AND (v_action IS NULL OR v_action = 'ALL' OR a.action = v_action)
    AND (v_entity IS NULL OR v_entity = 'ALL' OR a.entity_type = v_entity)
    AND (v_outcome IS NULL OR v_outcome = 'ALL' OR a.outcome = v_outcome);

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_rows
  FROM (
    SELECT
      a.id, a.occurred_at, a.actor_id, a.actor_role, a.actor_aal,
      a.entity_type, a.entity_id, a.action, a.outcome,
      a.before_data, a.after_data, a.correlation_id,
      a.kardex_ref_type, a.kardex_ref_id, a.rejection_reason
    FROM public.admin_audit_log a
    WHERE (p_date_from IS NULL OR a.occurred_at >= p_date_from)
      AND (p_date_to IS NULL OR a.occurred_at <= p_date_to)
      AND (p_actor_id IS NULL OR a.actor_id = p_actor_id)
      AND (v_action IS NULL OR v_action = 'ALL' OR a.action = v_action)
      AND (v_entity IS NULL OR v_entity = 'ALL' OR a.entity_type = v_entity)
      AND (v_outcome IS NULL OR v_outcome = 'ALL' OR a.outcome = v_outcome)
    ORDER BY a.occurred_at DESC, a.id DESC
    LIMIT v_limit OFFSET v_offset
  ) t;

  RETURN jsonb_build_object(
    'rows', v_rows,
    'total', v_total,
    'page', COALESCE(p_page, 0),
    'limit', v_limit
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_admin_audit_log_page(TIMESTAMPTZ, TIMESTAMPTZ, UUID, TEXT, TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_audit_log_page(TIMESTAMPTZ, TIMESTAMPTZ, UUID, TEXT, TEXT, TEXT, INTEGER, INTEGER) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
