-- ============================================================================
-- MIGRACIÓN 14: KARDEX DE INVENTARIO (TRAZABILIDAD, CORTES Y CONCILIACIÓN)
-- FECHA: 2026-12-31
-- OBJETIVO:
-- 1. Registrar en la misma transacción cada cambio efectivo de public.products.stock
--    mediante una única fuente de verdad (trigger AFTER INSERT/UPDATE/DELETE).
-- 2. Diferenciar acciones públicas, administrativas y del sistema con actor en servidor.
-- 3. Proveer saldo inicial idempotente, cortes verificables, inmutabilidad y RPCs
--    paginadas y de conciliación controladas por permisos de inventario.
-- ============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Tabla principal de Kardex (sin FK CASCADE para conservar historial si se retira el producto)
CREATE TABLE IF NOT EXISTS public.inventory_kardex (
  id BIGSERIAL PRIMARY KEY,
  product_id UUID NOT NULL,
  sku TEXT NOT NULL,
  product_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  movement_type TEXT NOT NULL CHECK (movement_type IN (
    'SALDO_INICIAL',
    'VENTA',
    'EDICION_PEDIDO',
    'CANCELACION_PEDIDO',
    'REACTIVACION_PEDIDO',
    'RESERVA_APARTADO',
    'LIBERACION_APARTADO',
    'VENCIMIENTO_APARTADO',
    'AJUSTE_MANUAL',
    'IMPORTACION_EXCEL',
    'BAJA_PRODUCTO'
  )),
  quantity_delta INTEGER NOT NULL,
  previous_stock INTEGER NOT NULL,
  new_stock INTEGER NOT NULL,
  reason TEXT NOT NULL,
  reference_type TEXT,
  reference_id TEXT,
  actor_scope TEXT NOT NULL CHECK (actor_scope IN ('public', 'admin', 'system')),
  actor_id UUID,
  CONSTRAINT chk_kardex_balance CHECK (previous_stock + quantity_delta = new_stock)
);

CREATE INDEX IF NOT EXISTS idx_kardex_product_id_id ON public.inventory_kardex (product_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_kardex_sku ON public.inventory_kardex (sku);
CREATE INDEX IF NOT EXISTS idx_kardex_created_at ON public.inventory_kardex (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_kardex_type ON public.inventory_kardex (movement_type);

-- 2. Tabla de cortes verificables
CREATE TABLE IF NOT EXISTS public.inventory_kardex_cutoffs (
  id BIGSERIAL PRIMARY KEY,
  cutoff_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  product_id UUID NOT NULL,
  sku TEXT NOT NULL,
  opening_stock INTEGER NOT NULL,
  total_in INTEGER NOT NULL,
  total_out INTEGER NOT NULL,
  closing_stock INTEGER NOT NULL,
  actual_stock INTEGER NOT NULL,
  is_reconciled BOOLEAN NOT NULL,
  last_kardex_id BIGINT,
  created_by UUID
);

CREATE INDEX IF NOT EXISTS idx_kardex_cutoffs_product ON public.inventory_kardex_cutoffs (product_id, cutoff_at DESC);

-- 3. Helper de autorización para inventario (reutiliza modelo de permisos de JBS)
CREATE OR REPLACE FUNCTION public.has_inventory_permission()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles r
    WHERE r.user_id = auth.uid()
      AND (
        (r.role = 'admin' AND (auth.jwt() ->> 'aal') = 'aal2')
        OR (
          r.role IN ('empleado', 'vendedor', 'inventario', 'personalizado')
          AND COALESCE((r.permissions ->> 'productos')::BOOLEAN, false) = true
        )
      )
  );
$$;

REVOKE ALL ON FUNCTION public.has_inventory_permission() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_inventory_permission() TO authenticated;

-- 4. Seguridad estricta en tablas del Kardex (solo lectura para personal con permiso de productos)
ALTER TABLE public.inventory_kardex ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_kardex_cutoffs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.inventory_kardex, public.inventory_kardex_cutoffs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.inventory_kardex_id_seq, public.inventory_kardex_cutoffs_id_seq FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.inventory_kardex, public.inventory_kardex_cutoffs TO authenticated;

DROP POLICY IF EXISTS jbs_kardex_select ON public.inventory_kardex;
CREATE POLICY jbs_kardex_select ON public.inventory_kardex
  FOR SELECT TO authenticated
  USING (public.has_inventory_permission());

DROP POLICY IF EXISTS jbs_kardex_cutoffs_select ON public.inventory_kardex_cutoffs;
CREATE POLICY jbs_kardex_cutoffs_select ON public.inventory_kardex_cutoffs
  FOR SELECT TO authenticated
  USING (public.has_inventory_permission());

-- 5. Inmutabilidad del historial (prohíbe UPDATE y DELETE)
CREATE OR REPLACE FUNCTION public.jbs_prevent_kardex_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'El historial del Kardex es inmutable y no puede modificarse ni eliminarse.' USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_kardex_immutable ON public.inventory_kardex;
CREATE TRIGGER trg_kardex_immutable
  BEFORE UPDATE OR DELETE ON public.inventory_kardex
  FOR EACH ROW EXECUTE FUNCTION public.jbs_prevent_kardex_mutation();

-- 6. Única fuente de registro: trigger sobre public.products
CREATE OR REPLACE FUNCTION public.jbs_products_kardex_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_type TEXT;
  v_reason TEXT;
  v_ref_type TEXT;
  v_ref_id TEXT;
  v_actor_scope TEXT;
  v_actor_id UUID;
  v_sku TEXT;
  v_name TEXT;
  v_delta INTEGER;
BEGIN
  v_actor_id := auth.uid();
  v_type := NULLIF(BTRIM(current_setting('jbs.kardex_type', true)), '');
  v_reason := NULLIF(BTRIM(current_setting('jbs.kardex_reason', true)), '');
  v_ref_type := NULLIF(BTRIM(current_setting('jbs.kardex_ref_type', true)), '');
  v_ref_id := NULLIF(BTRIM(current_setting('jbs.kardex_ref_id', true)), '');
  v_actor_scope := NULLIF(BTRIM(current_setting('jbs.kardex_actor_scope', true)), '');

  IF v_actor_scope IS NULL THEN
    v_actor_scope := CASE WHEN v_actor_id IS NOT NULL THEN 'admin' ELSE 'system' END;
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_sku := COALESCE(NULLIF(BTRIM(NEW.sku), ''), 'SIN-SKU-' || left(NEW.id::text, 8));
    v_name := COALESCE(NULLIF(BTRIM(NEW.name), ''), 'Producto');
    IF NOT EXISTS (
      SELECT 1 FROM public.inventory_kardex
      WHERE product_id = NEW.id AND movement_type = 'SALDO_INICIAL'
    ) THEN
      INSERT INTO public.inventory_kardex (
        product_id, sku, product_name, movement_type,
        quantity_delta, previous_stock, new_stock,
        reason, reference_type, reference_id,
        actor_scope, actor_id
      ) VALUES (
        NEW.id, v_sku, v_name, 'SALDO_INICIAL',
        COALESCE(NEW.stock, 0), 0, COALESCE(NEW.stock, 0),
        COALESCE(v_reason, 'Alta de producto / Saldo inicial'),
        COALESCE(v_ref_type, 'product'),
        COALESCE(v_ref_id, NEW.id::text),
        v_actor_scope, v_actor_id
      );
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.stock IS NOT DISTINCT FROM OLD.stock THEN
      RETURN NEW;
    END IF;

    -- Exigir motivo explícito cuando un cliente autenticado modifica stock directamente
    IF v_actor_id IS NOT NULL AND v_reason IS NULL THEN
      RAISE EXCEPTION 'Se requiere un motivo para ajustar el inventario manualmente.' USING ERRCODE = 'P0001';
    END IF;

    v_delta := COALESCE(NEW.stock, 0) - COALESCE(OLD.stock, 0);
    v_sku := COALESCE(NULLIF(BTRIM(NEW.sku), ''), NULLIF(BTRIM(OLD.sku), ''), 'SIN-SKU-' || left(NEW.id::text, 8));
    v_name := COALESCE(NULLIF(BTRIM(NEW.name), ''), NULLIF(BTRIM(OLD.name), ''), 'Producto');

    INSERT INTO public.inventory_kardex (
      product_id, sku, product_name, movement_type,
      quantity_delta, previous_stock, new_stock,
      reason, reference_type, reference_id,
      actor_scope, actor_id
    ) VALUES (
      NEW.id, v_sku, v_name,
      COALESCE(v_type, 'AJUSTE_MANUAL'),
      v_delta, COALESCE(OLD.stock, 0), COALESCE(NEW.stock, 0),
      COALESCE(v_reason, 'Ajuste de inventario'),
      COALESCE(v_ref_type, 'product'),
      COALESCE(v_ref_id, NEW.id::text),
      v_actor_scope, v_actor_id
    );
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF COALESCE(OLD.stock, 0) <> 0 THEN
      v_sku := COALESCE(NULLIF(BTRIM(OLD.sku), ''), 'SIN-SKU-' || left(OLD.id::text, 8));
      v_name := COALESCE(NULLIF(BTRIM(OLD.name), ''), 'Producto');
      INSERT INTO public.inventory_kardex (
        product_id, sku, product_name, movement_type,
        quantity_delta, previous_stock, new_stock,
        reason, reference_type, reference_id,
        actor_scope, actor_id
      ) VALUES (
        OLD.id, v_sku, v_name, 'BAJA_PRODUCTO',
        -OLD.stock, OLD.stock, 0,
        COALESCE(v_reason, 'Retiro de producto del catálogo'),
        'product', OLD.id::text,
        v_actor_scope, v_actor_id
      );
    END IF;
    RETURN OLD;
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS jbs_products_kardex_audit ON public.products;
CREATE TRIGGER jbs_products_kardex_audit
  AFTER INSERT OR UPDATE OF stock OR DELETE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.jbs_products_kardex_audit();

-- 7. Inicialización idempotente de saldos iniciales para productos existentes
CREATE OR REPLACE FUNCTION public.init_kardex_opening_balances()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_inserted INTEGER := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(918273645);

  INSERT INTO public.inventory_kardex (
    product_id, sku, product_name, movement_type,
    quantity_delta, previous_stock, new_stock,
    reason, reference_type, reference_id,
    actor_scope, actor_id
  )
  SELECT
    p.id,
    COALESCE(NULLIF(BTRIM(p.sku), ''), 'SIN-SKU-' || left(p.id::text, 8)),
    COALESCE(NULLIF(BTRIM(p.name), ''), 'Producto'),
    'SALDO_INICIAL',
    COALESCE(p.stock, 0),
    0,
    COALESCE(p.stock, 0),
    'Inicialización de saldo base Kardex',
    'product',
    p.id::text,
    'system',
    NULL
  FROM public.products p
  WHERE NOT EXISTS (
    SELECT 1 FROM public.inventory_kardex k
    WHERE k.product_id = p.id AND k.movement_type = 'SALDO_INICIAL'
  );

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION public.init_kardex_opening_balances() FROM PUBLIC, anon, authenticated;

-- 8. Corte verificable por producto (sin reconstruir movimientos pasados)
CREATE OR REPLACE FUNCTION public.create_kardex_cutoff(p_product_id UUID DEFAULT NULL)
RETURNS SETOF public.inventory_kardex_cutoffs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.has_inventory_permission() THEN
    RAISE EXCEPTION 'Se requiere permiso de inventario para generar cortes.' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH stats AS (
    SELECT
      p.id AS product_id,
      COALESCE(NULLIF(BTRIM(p.sku), ''), 'SIN-SKU-' || left(p.id::text, 8)) AS sku,
      COALESCE((
        SELECT k.new_stock FROM public.inventory_kardex k
        WHERE k.product_id = p.id AND k.movement_type = 'SALDO_INICIAL'
        ORDER BY k.id ASC LIMIT 1
      ), 0) AS opening_stock,
      COALESCE((
        SELECT SUM(k.quantity_delta)::INT FROM public.inventory_kardex k
        WHERE k.product_id = p.id AND k.movement_type <> 'SALDO_INICIAL' AND k.quantity_delta > 0
      ), 0) AS total_in,
      COALESCE((
        SELECT SUM(ABS(k.quantity_delta))::INT FROM public.inventory_kardex k
        WHERE k.product_id = p.id AND k.movement_type <> 'SALDO_INICIAL' AND k.quantity_delta < 0
      ), 0) AS total_out,
      COALESCE((
        SELECT SUM(k.quantity_delta)::INT FROM public.inventory_kardex k
        WHERE k.product_id = p.id
      ), 0) AS closing_stock,
      COALESCE(p.stock, 0) AS actual_stock,
      (SELECT MAX(k.id) FROM public.inventory_kardex k WHERE k.product_id = p.id) AS last_kardex_id
    FROM public.products p
    WHERE p_product_id IS NULL OR p.id = p_product_id
  )
  INSERT INTO public.inventory_kardex_cutoffs (
    product_id, sku, opening_stock, total_in, total_out,
    closing_stock, actual_stock, is_reconciled, last_kardex_id, created_by
  )
  SELECT
    s.product_id,
    s.sku,
    s.opening_stock,
    s.total_in,
    s.total_out,
    s.closing_stock,
    s.actual_stock,
    (s.opening_stock + s.total_in - s.total_out = s.closing_stock AND s.closing_stock = s.actual_stock),
    s.last_kardex_id,
    auth.uid()
  FROM stats s
  RETURNING *;
END;
$$;

REVOKE ALL ON FUNCTION public.create_kardex_cutoff(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_kardex_cutoff(UUID) TO authenticated;

-- 9. Ajuste manual e importación controlada con motivo obligatorio
CREATE OR REPLACE FUNCTION public.adjust_product_stock_atomic(
  p_product_id UUID,
  p_new_stock INTEGER,
  p_reason TEXT,
  p_movement_type TEXT DEFAULT 'AJUSTE_MANUAL',
  p_reference_id TEXT DEFAULT NULL
) RETURNS public.products
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_prod public.products;
  v_clean_reason TEXT;
  v_type TEXT;
BEGIN
  IF NOT public.has_inventory_permission() THEN
    RAISE EXCEPTION 'Se requiere permiso de inventario para ajustar existencias.' USING ERRCODE = '42501';
  END IF;

  IF p_new_stock IS NULL OR p_new_stock < 0 THEN
    RAISE EXCEPTION 'El nuevo stock debe ser un entero mayor o igual a 0.';
  END IF;

  v_clean_reason := NULLIF(BTRIM(COALESCE(p_reason, '')), '');
  IF v_clean_reason IS NULL OR length(v_clean_reason) < 3 THEN
    RAISE EXCEPTION 'Debes indicar un motivo válido (mínimo 3 caracteres) para ajustar el inventario.';
  END IF;

  v_type := CASE
    WHEN p_movement_type IN ('AJUSTE_MANUAL', 'IMPORTACION_EXCEL') THEN p_movement_type
    ELSE 'AJUSTE_MANUAL'
  END;

  SELECT * INTO v_prod FROM public.products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Producto no encontrado.';
  END IF;

  IF v_prod.stock IS NOT DISTINCT FROM p_new_stock THEN
    RETURN v_prod;
  END IF;

  PERFORM set_config('jbs.kardex_type', v_type, true);
  PERFORM set_config('jbs.kardex_reason', v_clean_reason, true);
  PERFORM set_config('jbs.kardex_ref_type', CASE WHEN v_type = 'IMPORTACION_EXCEL' THEN 'import' ELSE 'manual' END, true);
  PERFORM set_config('jbs.kardex_ref_id', COALESCE(NULLIF(BTRIM(p_reference_id), ''), p_product_id::text), true);
  PERFORM set_config('jbs.kardex_actor_scope', 'admin', true);

  UPDATE public.products SET stock = p_new_stock WHERE id = p_product_id RETURNING * INTO v_prod;

  PERFORM set_config('jbs.kardex_type', '', true);
  PERFORM set_config('jbs.kardex_reason', '', true);
  PERFORM set_config('jbs.kardex_ref_type', '', true);
  PERFORM set_config('jbs.kardex_ref_id', '', true);
  PERFORM set_config('jbs.kardex_actor_scope', '', true);

  RETURN v_prod;
END;
$$;

REVOKE ALL ON FUNCTION public.adjust_product_stock_atomic(UUID, INTEGER, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.adjust_product_stock_atomic(UUID, INTEGER, TEXT, TEXT, TEXT) TO authenticated;

-- 10. RPC paginada y exportación segura (controlada por permisos de inventario, sin datos de compradores)
CREATE OR REPLACE FUNCTION public.get_inventory_kardex_page(
  p_sku TEXT DEFAULT NULL,
  p_type TEXT DEFAULT NULL,
  p_reference TEXT DEFAULT NULL,
  p_date_from TIMESTAMPTZ DEFAULT NULL,
  p_date_to TIMESTAMPTZ DEFAULT NULL,
  p_page INTEGER DEFAULT 0,
  p_limit INTEGER DEFAULT 25
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 25), 1), 5000);
  v_offset INTEGER := GREATEST(COALESCE(p_page, 0), 0) * v_limit;
  v_sku TEXT := NULLIF(BTRIM(COALESCE(p_sku, '')), '');
  v_type TEXT := NULLIF(BTRIM(COALESCE(p_type, '')), '');
  v_ref TEXT := NULLIF(BTRIM(COALESCE(p_reference, '')), '');
  v_total BIGINT;
  v_total_in BIGINT;
  v_total_out BIGINT;
  v_opening BIGINT;
  v_closing BIGINT;
  v_rows JSONB;
BEGIN
  IF NOT public.has_inventory_permission() THEN
    RAISE EXCEPTION 'Se requiere permiso de inventario para consultar el Kardex.' USING ERRCODE = '42501';
  END IF;

  SELECT
    COUNT(*),
    COALESCE(SUM(CASE WHEN k.movement_type <> 'SALDO_INICIAL' AND k.quantity_delta > 0 THEN k.quantity_delta ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN k.movement_type <> 'SALDO_INICIAL' AND k.quantity_delta < 0 THEN ABS(k.quantity_delta) ELSE 0 END), 0)
  INTO v_total, v_total_in, v_total_out
  FROM public.inventory_kardex k
  WHERE (v_sku IS NULL OR k.sku ILIKE '%' || v_sku || '%' OR k.product_name ILIKE '%' || v_sku || '%')
    AND (v_type IS NULL OR v_type = 'ALL' OR k.movement_type = v_type)
    AND (v_ref IS NULL OR COALESCE(k.reference_id, '') ILIKE '%' || v_ref || '%' OR k.reason ILIKE '%' || v_ref || '%')
    AND (p_date_from IS NULL OR k.created_at >= p_date_from)
    AND (p_date_to IS NULL OR k.created_at <= p_date_to);

  -- Saldo inicial y final del conjunto filtrado (por primer y último movimiento o suma neta)
  SELECT COALESCE((
    SELECT k.previous_stock FROM public.inventory_kardex k
    WHERE (v_sku IS NULL OR k.sku ILIKE '%' || v_sku || '%' OR k.product_name ILIKE '%' || v_sku || '%')
      AND (v_type IS NULL OR v_type = 'ALL' OR k.movement_type = v_type)
      AND (v_ref IS NULL OR COALESCE(k.reference_id, '') ILIKE '%' || v_ref || '%' OR k.reason ILIKE '%' || v_ref || '%')
      AND (p_date_from IS NULL OR k.created_at >= p_date_from)
      AND (p_date_to IS NULL OR k.created_at <= p_date_to)
    ORDER BY k.id ASC LIMIT 1
  ), 0) INTO v_opening;

  SELECT COALESCE((
    SELECT k.new_stock FROM public.inventory_kardex k
    WHERE (v_sku IS NULL OR k.sku ILIKE '%' || v_sku || '%' OR k.product_name ILIKE '%' || v_sku || '%')
      AND (v_type IS NULL OR v_type = 'ALL' OR k.movement_type = v_type)
      AND (v_ref IS NULL OR COALESCE(k.reference_id, '') ILIKE '%' || v_ref || '%' OR k.reason ILIKE '%' || v_ref || '%')
      AND (p_date_from IS NULL OR k.created_at >= p_date_from)
      AND (p_date_to IS NULL OR k.created_at <= p_date_to)
    ORDER BY k.id DESC LIMIT 1
  ), 0) INTO v_closing;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_rows
  FROM (
    SELECT
      k.id, k.product_id, k.sku, k.product_name, k.created_at,
      k.movement_type, k.quantity_delta, k.previous_stock, k.new_stock,
      k.reason, k.reference_type, k.reference_id, k.actor_scope, k.actor_id
    FROM public.inventory_kardex k
    WHERE (v_sku IS NULL OR k.sku ILIKE '%' || v_sku || '%' OR k.product_name ILIKE '%' || v_sku || '%')
      AND (v_type IS NULL OR v_type = 'ALL' OR k.movement_type = v_type)
      AND (v_ref IS NULL OR COALESCE(k.reference_id, '') ILIKE '%' || v_ref || '%' OR k.reason ILIKE '%' || v_ref || '%')
      AND (p_date_from IS NULL OR k.created_at >= p_date_from)
      AND (p_date_to IS NULL OR k.created_at <= p_date_to)
    ORDER BY k.id DESC
    LIMIT v_limit OFFSET v_offset
  ) t;

  RETURN jsonb_build_object(
    'rows', v_rows,
    'total', v_total,
    'summary', jsonb_build_object(
      'openingBalance', v_opening,
      'totalIn', v_total_in,
      'totalOut', v_total_out,
      'closingBalance', v_closing
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_inventory_kardex_page(TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_inventory_kardex_page(TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, INTEGER) TO authenticated;

-- 11. Conciliación por SKU: saldo inicial + deltas = saldo final = stock actual
CREATE OR REPLACE FUNCTION public.get_inventory_kardex_reconciliation(p_sku TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_sku TEXT := NULLIF(BTRIM(COALESCE(p_sku, '')), '');
  v_items JSONB;
BEGIN
  IF NOT public.has_inventory_permission() THEN
    RAISE EXCEPTION 'Se requiere permiso de inventario para conciliar el Kardex.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_items
  FROM (
    SELECT
      p.id AS product_id,
      COALESCE(NULLIF(BTRIM(p.sku), ''), 'SIN-SKU-' || left(p.id::text, 8)) AS sku,
      p.name AS product_name,
      COALESCE((
        SELECT k.new_stock FROM public.inventory_kardex k
        WHERE k.product_id = p.id AND k.movement_type = 'SALDO_INICIAL'
        ORDER BY k.id ASC LIMIT 1
      ), 0) AS opening_stock,
      COALESCE((
        SELECT SUM(k.quantity_delta)::INT FROM public.inventory_kardex k
        WHERE k.product_id = p.id AND k.movement_type <> 'SALDO_INICIAL'
      ), 0) AS sum_deltas,
      COALESCE((
        SELECT SUM(k.quantity_delta)::INT FROM public.inventory_kardex k
        WHERE k.product_id = p.id
      ), 0) AS kardex_final_stock,
      COALESCE(p.stock, 0) AS actual_stock,
      (COALESCE((
        SELECT SUM(k.quantity_delta)::INT FROM public.inventory_kardex k
        WHERE k.product_id = p.id
      ), 0) = COALESCE(p.stock, 0)) AS is_reconciled
    FROM public.products p
    WHERE v_sku IS NULL OR p.sku ILIKE '%' || v_sku || '%' OR p.name ILIKE '%' || v_sku || '%'
    ORDER BY p.sku ASC
  ) t;

  RETURN v_items;
END;
$$;

REVOKE ALL ON FUNCTION public.get_inventory_kardex_reconciliation(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_inventory_kardex_reconciliation(TEXT) TO authenticated;

-- 12. Actualizar funciones y triggers existentes para propagar contexto Kardex (sin duplicar lógica de stock)

-- 12a. create_order_atomic (genera v_order_id previo para reference_id trazable)
CREATE OR REPLACE FUNCTION public.create_order_atomic(order_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_order_id UUID := gen_random_uuid();
    new_order RECORD;
    v_items JSONB;
    is_layaway BOOLEAN := FALSE;
    v_layaway_id UUID := NULL;
    v_layaway_rec RECORD;
    v_delivery_type TEXT;

    v_norm_name TEXT;
    v_norm_email TEXT;
    v_norm_phone TEXT;
    v_norm_address TEXT;
    v_norm_dept TEXT;
    v_norm_muni TEXT;
    v_existing_customer_id UUID;
    v_customer_id UUID;

    v_payment_method_input TEXT;
    v_canonical_payment_method TEXT;

    r_item RECORD;
    v_prod_rec RECORD;
    v_layaway_item RECORD;
    v_unit_price NUMERIC(12,2);
    v_item_total NUMERIC(12,2);
    v_remaining_reserved INT;
    v_extra_to_deduct INT;
    v_official_items JSONB := '[]'::JSONB;

    v_subtotal NUMERIC(12,2) := 0.00;
    v_discount NUMERIC(12,2) := 0.00;
    v_delivery_cost NUMERIC(12,2) := 0.00;
    v_delivery_name TEXT;
    v_delivery_id UUID := NULL;
    v_total NUMERIC(12,2) := 0.00;

    v_coupon_param JSONB;
    v_coupon_code TEXT := NULL;
    v_coupon_id UUID := NULL;
    v_coupon_rec RECORD;
    v_official_coupon JSONB := NULL;
    v_delivery_method_param TEXT;
    v_del_rec RECORD;
    v_actor_scope TEXT := CASE WHEN auth.uid() IS NULL THEN 'public' ELSE 'admin' END;
BEGIN
    PERFORM set_config('jbs.in_atomic_order', 'true', true);

    v_norm_name := TRIM(COALESCE(order_data->>'customerName', ''));
    IF v_norm_name = '' OR LENGTH(v_norm_name) < 2 OR LENGTH(v_norm_name) > 150 THEN
        RAISE EXCEPTION 'El nombre del cliente debe tener entre 2 y 150 caracteres.';
    END IF;

    v_norm_email := LOWER(TRIM(COALESCE(order_data->>'customerEmail', '')));
    IF v_norm_email = '' OR v_norm_email !~* '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' THEN
        RAISE EXCEPTION 'El formato del correo electrónico "%" no es válido.', v_norm_email;
    END IF;

    v_norm_phone := REGEXP_REPLACE(TRIM(COALESCE(order_data->>'customerPhone', '')), '[^0-9\+\-\s\(\)]', '', 'g');
    IF v_norm_phone = '' OR LENGTH(v_norm_phone) < 7 OR LENGTH(v_norm_phone) > 25 THEN
        RAISE EXCEPTION 'El número de teléfono debe tener entre 7 y 25 caracteres.';
    END IF;

    v_norm_address := TRIM(COALESCE(order_data->>'customerAddress', ''));
    v_norm_dept := TRIM(COALESCE(order_data->>'department', 'Francisco Morazán'));
    v_norm_muni := TRIM(COALESCE(order_data->>'municipality', 'Distrito Central'));

    v_items := order_data->'items';
    IF v_items IS NULL OR jsonb_typeof(v_items) != 'array' OR jsonb_array_length(v_items) = 0 THEN
        RAISE EXCEPTION 'El pedido debe contener al menos un producto válido en el carrito.';
    END IF;

    v_payment_method_input := TRIM(COALESCE(order_data->>'paymentMethod', ''));
    SELECT name INTO v_canonical_payment_method FROM public.payment_methods WHERE LOWER(TRIM(name)) = LOWER(v_payment_method_input) LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'El método de pago "%" no es válido o no está disponible.', v_payment_method_input; END IF;

    is_layaway := COALESCE((order_data->>'is_layaway_order')::BOOLEAN, false);
    IF (order_data->>'layaway_id' IS NOT NULL AND TRIM(order_data->>'layaway_id') != '') OR
       (order_data->>'layaway_code' IS NOT NULL AND TRIM(order_data->>'layaway_code') != '') THEN
        is_layaway := TRUE;

        IF order_data->>'layaway_code' IS NOT NULL AND TRIM(order_data->>'layaway_code') != '' THEN
            SELECT * INTO v_layaway_rec FROM public.layaways WHERE UPPER(code) = UPPER(TRIM(order_data->>'layaway_code')) LIMIT 1;
        ELSE
            BEGIN
                v_layaway_id := (order_data->>'layaway_id')::UUID;
                SELECT * INTO v_layaway_rec FROM public.layaways WHERE id = v_layaway_id LIMIT 1;
            EXCEPTION WHEN OTHERS THEN
                SELECT * INTO v_layaway_rec FROM public.layaways WHERE UPPER(code) = UPPER(TRIM(order_data->>'layaway_id')) LIMIT 1;
            END;
        END IF;

        IF NOT FOUND OR v_layaway_rec.id IS NULL THEN RAISE EXCEPTION 'El apartado especificado no existe o no es válido.'; END IF;
        IF v_layaway_rec.status != 'active' THEN RAISE EXCEPTION 'El apartado no se encuentra activo.'; END IF;
        IF v_layaway_rec.expires_at IS NOT NULL AND v_layaway_rec.expires_at < now() THEN RAISE EXCEPTION 'El apartado ha expirado.'; END IF;
        v_layaway_id := v_layaway_rec.id;
    END IF;

    v_delivery_type := LOWER(TRIM(COALESCE(order_data->>'delivery_type', 'standard')));

    FOR r_item IN
        SELECT
            COALESCE(x.product_id, x.id, x."productId")::UUID AS product_id,
            SUM(x.quantity)::INT AS total_qty,
            BOOL_OR(COALESCE(x.wrap_gift, false)) AS wrap_gift
        FROM jsonb_to_recordset(v_items) AS x(id TEXT, product_id TEXT, "productId" TEXT, quantity NUMERIC, wrap_gift BOOLEAN)
        GROUP BY COALESCE(x.product_id, x.id, x."productId")::UUID
        ORDER BY product_id
    LOOP
        SELECT id, name, sku, "sellingPrice", "discountPrice", stock, "imageUrl"
        INTO v_prod_rec FROM public.products WHERE id = r_item.product_id FOR UPDATE;

        IF NOT FOUND THEN RAISE EXCEPTION 'El producto con ID % ya no existe.', r_item.product_id; END IF;

        IF v_prod_rec."discountPrice" IS NOT NULL AND v_prod_rec."discountPrice" > 0 AND v_prod_rec."discountPrice" < v_prod_rec."sellingPrice" THEN
            v_unit_price := ROUND(v_prod_rec."discountPrice"::NUMERIC, 2);
        ELSE
            v_unit_price := ROUND(v_prod_rec."sellingPrice"::NUMERIC, 2);
        END IF;

        v_item_total := ROUND((v_unit_price * r_item.total_qty), 2);
        v_subtotal := v_subtotal + v_item_total;

        IF is_layaway = TRUE AND v_layaway_id IS NOT NULL THEN
            SELECT * INTO v_layaway_item FROM public.layaway_items WHERE layaway_id = v_layaway_id AND product_id = r_item.product_id FOR UPDATE;
            IF NOT FOUND THEN RAISE EXCEPTION 'El producto "%" no pertenece al apartado especificado.', v_prod_rec.name; END IF;

            v_remaining_reserved := v_layaway_item.quantity_reserved - v_layaway_item.quantity_bought;
            v_extra_to_deduct := CASE WHEN v_remaining_reserved > 0 THEN (CASE WHEN r_item.total_qty > v_remaining_reserved THEN r_item.total_qty - v_remaining_reserved ELSE 0 END) ELSE r_item.total_qty END;

            IF v_extra_to_deduct > 0 THEN
                IF v_prod_rec.stock < v_extra_to_deduct THEN
                    RAISE EXCEPTION 'STOCK_INSUFICIENTE:%|disponible:%|solicitado:%', v_prod_rec.name, v_prod_rec.stock, v_extra_to_deduct;
                END IF;
                PERFORM set_config('jbs.kardex_type', 'VENTA', true);
                PERFORM set_config('jbs.kardex_reason', 'Venta excedente sobre reserva de apartado', true);
                PERFORM set_config('jbs.kardex_ref_type', 'order', true);
                PERFORM set_config('jbs.kardex_ref_id', v_order_id::text, true);
                PERFORM set_config('jbs.kardex_actor_scope', v_actor_scope, true);
                UPDATE public.products SET stock = stock - v_extra_to_deduct WHERE id = r_item.product_id;
            END IF;

            UPDATE public.layaway_items SET quantity_bought = quantity_bought + r_item.total_qty WHERE id = v_layaway_item.id;
        ELSE
            IF v_prod_rec.stock < r_item.total_qty THEN
                RAISE EXCEPTION 'STOCK_INSUFICIENTE:%|disponible:%|solicitado:%', v_prod_rec.name, v_prod_rec.stock, r_item.total_qty;
            END IF;
            PERFORM set_config('jbs.kardex_type', 'VENTA', true);
            PERFORM set_config('jbs.kardex_reason', 'Venta en pedido', true);
            PERFORM set_config('jbs.kardex_ref_type', 'order', true);
            PERFORM set_config('jbs.kardex_ref_id', v_order_id::text, true);
            PERFORM set_config('jbs.kardex_actor_scope', v_actor_scope, true);
            UPDATE public.products SET stock = stock - r_item.total_qty WHERE id = r_item.product_id;
        END IF;

        v_official_items := v_official_items || jsonb_build_object(
            'id', v_prod_rec.id,
            'product_id', v_prod_rec.id,
            'productId', v_prod_rec.id,
            'name', v_prod_rec.name,
            'sku', COALESCE(v_prod_rec.sku, ''),
            'price', v_unit_price,
            'quantity', r_item.total_qty,
            'total', v_item_total,
            'image_url', COALESCE(v_prod_rec."imageUrl", ''),
            'wrap_gift', r_item.wrap_gift,
            'product', jsonb_build_object(
                'id', v_prod_rec.id,
                'name', v_prod_rec.name,
                'sellingPrice', v_prod_rec."sellingPrice",
                'discountPrice', v_prod_rec."discountPrice"
            )
        );
    END LOOP;

    v_coupon_param := order_data->'coupon';
    IF v_coupon_param IS NOT NULL AND jsonb_typeof(v_coupon_param) = 'object' THEN
        v_coupon_code := UPPER(TRIM(COALESCE(v_coupon_param->>'code', '')));
        IF v_coupon_param->>'id' IS NOT NULL THEN
            BEGIN v_coupon_id := (v_coupon_param->>'id')::UUID; EXCEPTION WHEN OTHERS THEN v_coupon_id := NULL; END;
        END IF;
    ELSIF order_data->>'couponCode' IS NOT NULL THEN
        v_coupon_code := UPPER(TRIM(COALESCE(order_data->>'couponCode', '')));
    END IF;

    IF v_coupon_code IS NOT NULL AND v_coupon_code != '' THEN
        SELECT id, code, "discountType", "discountValue", "isActive" INTO v_coupon_rec FROM public.coupons
        WHERE (UPPER(code) = v_coupon_code OR (v_coupon_id IS NOT NULL AND id = v_coupon_id)) AND "isActive" = true LIMIT 1;

        IF FOUND THEN
            v_discount := CASE WHEN v_coupon_rec."discountType" = 'percentage' THEN ROUND((v_subtotal * (v_coupon_rec."discountValue"::NUMERIC / 100.0)), 2) ELSE ROUND(v_coupon_rec."discountValue"::NUMERIC, 2) END;
            v_discount := LEAST(v_discount, v_subtotal);
            v_official_coupon := jsonb_build_object('id', v_coupon_rec.id, 'code', v_coupon_rec.code, 'discountType', v_coupon_rec."discountType", 'discountValue', v_coupon_rec."discountValue");
        END IF;
    END IF;

    IF v_delivery_type = 'party' THEN
        v_delivery_cost := 0.00;
        v_delivery_name := 'Entregar directamente el día de la fiesta';
    ELSIF v_delivery_type = 'pickup' OR LOWER(TRIM(COALESCE(order_data->>'deliveryMethodName', ''))) LIKE '%reco%' THEN
        v_delivery_cost := 0.00;
        v_delivery_name := 'Recoger en tienda';
    ELSE
        v_delivery_method_param := NULLIF(TRIM(COALESCE(order_data->>'deliveryMethodId', '')), '');
        IF v_delivery_method_param IS NULL THEN RAISE EXCEPTION 'Debe seleccionar un método de envío válido.'; END IF;
        BEGIN v_delivery_id := v_delivery_method_param::UUID; EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'Método de envío no válido.'; END;
        SELECT id, name, cost INTO v_del_rec FROM public.delivery_methods WHERE id = v_delivery_id LIMIT 1;
        IF NOT FOUND THEN RAISE EXCEPTION 'El método de envío seleccionado no existe.'; END IF;
        v_delivery_cost := ROUND(COALESCE(v_del_rec.cost, 0.00)::NUMERIC, 2);
        v_delivery_name := v_del_rec.name;
    END IF;

    v_total := GREATEST(v_subtotal - v_discount, 0.00) + v_delivery_cost;

    SELECT id INTO v_existing_customer_id FROM public.customers WHERE LOWER(email) = v_norm_email FOR UPDATE;
    IF FOUND THEN
        UPDATE public.customers
        SET name = v_norm_name, phone = COALESCE(NULLIF(v_norm_phone, ''), phone), address = COALESCE(NULLIF(v_norm_address, ''), address), "totalOrders" = COALESCE("totalOrders", 0) + 1
        WHERE id = v_existing_customer_id RETURNING id INTO v_customer_id;
    ELSE
        INSERT INTO public.customers (name, email, phone, address, "totalOrders", created_at)
        VALUES (v_norm_name, v_norm_email, v_norm_phone, v_norm_address, 1, NOW()) RETURNING id INTO v_customer_id;
    END IF;

    INSERT INTO public.orders (
        id, customer_id, "customerName", "customerEmail", "customerPhone", "customerAddress", department, municipality,
        "paymentMethod", "deliveryMethodId", "deliveryMethodName", items, subtotal, coupon, "discountAmount",
        "deliveryCost", total, status, date, is_layaway_order, layaway_id, delivery_type, wrap_gift
    ) VALUES (
        v_order_id, v_customer_id, v_norm_name, v_norm_email, v_norm_phone, v_norm_address, v_norm_dept, v_norm_muni,
        v_canonical_payment_method, v_delivery_id, v_delivery_name, v_official_items, v_subtotal, v_official_coupon,
        v_discount, v_delivery_cost, v_total, 'Pendiente', NOW(), is_layaway, v_layaway_id, v_delivery_type,
        COALESCE((order_data->>'wrap_gift')::BOOLEAN, false)
    ) RETURNING * INTO new_order;

    PERFORM set_config('jbs.kardex_type', '', true);
    PERFORM set_config('jbs.kardex_reason', '', true);
    PERFORM set_config('jbs.kardex_ref_type', '', true);
    PERFORM set_config('jbs.kardex_ref_id', '', true);
    PERFORM set_config('jbs.kardex_actor_scope', '', true);

    RETURN to_jsonb(new_order);
END;
$function$;

-- 12b. update_order_atomic (ediciones, cancelaciones, reactivaciones)
CREATE OR REPLACE FUNCTION public.update_order_atomic(
  p_id uuid, p_revision integer, p_patch jsonb
) RETURNS public.orders
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  prior public.orders;
  draft public.orders;
  line record;
  product public.products;
  reservation public.layaway_items;
  list_status text;
  delta integer;
  bought integer;
  requested_item jsonb;
  snapshot jsonb;
  pid uuid;
  qty integer;
  price numeric;
  extra numeric;
  v_kardex_type text;
  v_kardex_reason text;
BEGIN
  IF NOT EXISTS (
    SELECT FROM public.user_roles r WHERE r.user_id = auth.uid() AND (
      (r.role = 'admin' AND auth.jwt()->>'aal' = 'aal2') OR
      (r.role IN ('empleado','vendedor','personalizado','inventario')
       AND coalesce(r.permissions @> '{"pedidos":true}'::jsonb, r.role IN ('empleado','vendedor')))
    )
  ) THEN RAISE EXCEPTION 'Se requiere permiso de pedidos' USING ERRCODE='42501'; END IF;

  SELECT * INTO prior FROM public.orders WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR prior."isDeleted" IS TRUE THEN RAISE EXCEPTION 'Pedido no disponible'; END IF;
  IF prior.inventory_revision IS DISTINCT FROM p_revision THEN
    RAISE EXCEPTION 'El pedido cambió. Vuelve a abrirlo antes de guardar.' USING ERRCODE='P0001';
  END IF;
  IF jsonb_typeof(p_patch) IS DISTINCT FROM 'object' OR
     p_patch - ARRAY['customerName','customerEmail','customerPhone','customerAddress','paymentMethod',
       'deliveryMethodId','shippingCompany','trackingNumber','status','items',
       'adminDiscountValue','adminDiscountType'] <> '{}'::jsonb
  THEN RAISE EXCEPTION 'Campos de pedido no permitidos'; END IF;
  draft := jsonb_populate_record(prior,p_patch);
  IF nullif(btrim(draft.status),'') IS NULL OR draft.total IS NULL OR draft.total < 0 THEN
    RAISE EXCEPTION 'Estado o total inválido';
  END IF;
  IF draft."deliveryMethodId" IS DISTINCT FROM prior."deliveryMethodId" THEN
    IF draft."deliveryMethodId" IS NULL THEN
      draft."deliveryCost" := 0;
      draft."deliveryMethodName" := NULL;
    ELSE
      SELECT cost,name INTO STRICT draft."deliveryCost",draft."deliveryMethodName"
        FROM public.delivery_methods WHERE id=draft."deliveryMethodId";
    END IF;
  END IF;

  IF jsonb_typeof(draft.items) IS DISTINCT FROM 'array' OR jsonb_array_length(draft.items)=0 THEN
    RAISE EXCEPTION 'El pedido debe contener productos';
  END IF;

  IF p_patch ? 'items' THEN
    draft.items := '[]'::jsonb;
    draft.subtotal := 0;
    FOR requested_item IN SELECT value FROM jsonb_array_elements(p_patch->'items') LOOP
      pid := coalesce(requested_item#>>'{product,id}',requested_item->>'product_id',requested_item->>'productId',requested_item->>'id')::uuid;
      qty := (requested_item->>'quantity')::integer;
      IF pid IS NULL OR qty IS NULL OR qty<1 THEN RAISE EXCEPTION 'Producto o cantidad inválida'; END IF;
      SELECT value INTO snapshot FROM jsonb_array_elements(prior.items)
        WHERE coalesce(value#>>'{product,id}',value->>'product_id',value->>'productId',value->>'id')::uuid=pid
        LIMIT 1;
      IF snapshot IS NULL THEN
        SELECT * INTO STRICT product FROM public.products WHERE id=pid;
        snapshot := jsonb_build_object('id',pid,'product_id',pid,'productId',pid,'sku',product.sku,
          'name',product.name,'image_url',product."imageUrl",'wrap_gift',false,
          'product',jsonb_build_object('id',pid,'name',product.name,'imageUrl',product."imageUrl",
            'sellingPrice',product."sellingPrice",'discountPrice',product."discountPrice"));
      END IF;
      price := coalesce((snapshot->>'price')::numeric,
        least(nullif((snapshot#>>'{product,discountPrice}')::numeric,0),
              (snapshot#>>'{product,sellingPrice}')::numeric));
      IF price IS NULL OR price<0 THEN RAISE EXCEPTION 'Precio de producto inválido'; END IF;
      draft.subtotal := draft.subtotal + round(price*qty,2);
      draft.items := draft.items || jsonb_build_array(snapshot || jsonb_build_object(
        'id',pid,'quantity',qty,'price',price,'total',round(price*qty,2)));
    END LOOP;
  END IF;
  IF p_patch ?| ARRAY['items','adminDiscountValue','adminDiscountType']
      OR draft."deliveryMethodId" IS DISTINCT FROM prior."deliveryMethodId" THEN
    draft."discountAmount" := coalesce((prior.coupon->>'discountValue')::numeric,0);
    IF prior.coupon->>'discountType'='percentage' THEN
      draft."discountAmount" := round(draft.subtotal*draft."discountAmount"/100,2);
    END IF;
    draft."discountAmount" := least(draft.subtotal,draft."discountAmount");
    extra := coalesce(draft."adminDiscountValue",0);
    IF extra<0 THEN RAISE EXCEPTION 'Descuento inválido'; END IF;
    IF draft."adminDiscountType"='percentage' THEN extra := round(draft.subtotal*extra/100,2); END IF;
    draft.total := greatest(0,draft.subtotal-draft."discountAmount"-extra)+coalesce(draft."deliveryCost",0);
  END IF;
  IF prior.layaway_id IS NOT NULL THEN
    SELECT status INTO STRICT list_status FROM public.layaways WHERE id=prior.layaway_id FOR UPDATE;
  END IF;

  IF prior.status IS DISTINCT FROM 'Cancelado' AND draft.status = 'Cancelado' THEN
    v_kardex_type := 'CANCELACION_PEDIDO';
    v_kardex_reason := 'Cancelación de pedido (reintegro de existencias)';
  ELSIF prior.status = 'Cancelado' AND draft.status IS DISTINCT FROM 'Cancelado' THEN
    v_kardex_type := 'REACTIVACION_PEDIDO';
    v_kardex_reason := 'Reactivación de pedido cancelado';
  ELSE
    v_kardex_type := 'EDICION_PEDIDO';
    v_kardex_reason := 'Edición de cantidades en pedido';
  END IF;

  FOR line IN
    WITH changes AS (
      SELECT item, CASE WHEN prior.status='Cancelado' THEN 0 ELSE -1 END AS sign
        FROM jsonb_array_elements(prior.items) item
      UNION ALL
      SELECT item, CASE WHEN draft.status='Cancelado' THEN 0 ELSE 1 END
        FROM jsonb_array_elements(draft.items) item
    )
    SELECT coalesce(item#>>'{product,id}',item->>'product_id',item->>'productId',item->>'id')::uuid AS pid,
           bool_and(coalesce((item->>'quantity')::integer>0,false)) AS valid,
           sum(sign*(item->>'quantity')::integer)::integer AS change
      FROM changes GROUP BY 1 ORDER BY 1
  LOOP
    IF line.pid IS NULL OR NOT line.valid THEN RAISE EXCEPTION 'Producto o cantidad inválida'; END IF;
    delta := line.change;
    CONTINUE WHEN delta=0;
    SELECT * INTO STRICT product FROM public.products WHERE id=line.pid FOR UPDATE;
    IF prior.layaway_id IS NOT NULL THEN
      SELECT * INTO STRICT reservation FROM public.layaway_items
       WHERE layaway_id=prior.layaway_id AND product_id=line.pid FOR UPDATE;
      bought := reservation.quantity_bought + delta;
      IF bought IS NULL OR bought<0 THEN RAISE EXCEPTION 'Reserva inconsistente'; END IF;
      IF list_status='active' THEN
        delta := greatest(0,bought-reservation.quantity_reserved)
               - greatest(0,reservation.quantity_bought-reservation.quantity_reserved);
        UPDATE public.layaway_items SET quantity_bought=bought WHERE id=reservation.id;
      ELSE
        IF delta>0 THEN RAISE EXCEPTION 'No se puede ampliar un apartado cerrado'; END IF;
        UPDATE public.layaway_items SET quantity_bought=bought,
          quantity_reserved=least(quantity_reserved,bought) WHERE id=reservation.id;
        delta := delta + greatest(0,reservation.quantity_reserved-bought);
      END IF;
    END IF;
    IF product.stock IS NULL OR product.stock<delta THEN
      RAISE EXCEPTION 'Stock insuficiente para % (disponible: %, solicitado: %)', product.name,product.stock,delta;
    END IF;
    IF delta<>0 THEN
      PERFORM set_config('jbs.kardex_type', v_kardex_type, true);
      PERFORM set_config('jbs.kardex_reason', v_kardex_reason, true);
      PERFORM set_config('jbs.kardex_ref_type', 'order', true);
      PERFORM set_config('jbs.kardex_ref_id', p_id::text, true);
      PERFORM set_config('jbs.kardex_actor_scope', 'admin', true);
      UPDATE public.products SET stock=stock-delta WHERE id=line.pid;
    END IF;
  END LOOP;

  UPDATE public.orders SET
    "customerName"=draft."customerName", "customerEmail"=draft."customerEmail",
    "customerPhone"=draft."customerPhone", "customerAddress"=draft."customerAddress",
    "paymentMethod"=draft."paymentMethod", "deliveryMethodId"=draft."deliveryMethodId",
    "deliveryCost"=draft."deliveryCost", "deliveryMethodName"=draft."deliveryMethodName",
    "shippingCompany"=draft."shippingCompany", "trackingNumber"=draft."trackingNumber",
    status=draft.status, items=draft.items, subtotal=draft.subtotal,
    "discountAmount"=draft."discountAmount", "adminDiscountValue"=draft."adminDiscountValue",
    "adminDiscountType"=draft."adminDiscountType", total=draft.total,
    "cancelledAt"=CASE WHEN draft.status='Cancelado' THEN coalesce(prior."cancelledAt",now()) END,
    inventory_revision=prior.inventory_revision+1
  WHERE id=p_id RETURNING * INTO draft;

  PERFORM set_config('jbs.kardex_type', '', true);
  PERFORM set_config('jbs.kardex_reason', '', true);
  PERFORM set_config('jbs.kardex_ref_type', '', true);
  PERFORM set_config('jbs.kardex_ref_id', '', true);
  PERFORM set_config('jbs.kardex_actor_scope', '', true);

  RETURN draft;
END $$;

-- 12c. Triggers de apartados (layaway_items y layaways)
CREATE OR REPLACE FUNCTION public.reserve_product_stock()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    current_stock INT;
    prod_name TEXT;
    v_actor_scope TEXT := CASE WHEN auth.uid() IS NULL THEN 'public' ELSE 'admin' END;
BEGIN
    SELECT stock, name INTO current_stock, prod_name
    FROM products WHERE id = NEW.product_id FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Producto con ID % no encontrado.', NEW.product_id;
    END IF;

    IF current_stock < NEW.quantity_reserved THEN
        RAISE EXCEPTION 'Stock insuficiente para reservar "%": solicitado %, disponible %.', prod_name, NEW.quantity_reserved, current_stock;
    END IF;

    PERFORM set_config('jbs.kardex_type', 'RESERVA_APARTADO', true);
    PERFORM set_config('jbs.kardex_reason', 'Reserva en apartado', true);
    PERFORM set_config('jbs.kardex_ref_type', 'layaway', true);
    PERFORM set_config('jbs.kardex_ref_id', NEW.layaway_id::text, true);
    PERFORM set_config('jbs.kardex_actor_scope', v_actor_scope, true);

    UPDATE products SET stock = stock - NEW.quantity_reserved WHERE id = NEW.product_id;

    PERFORM set_config('jbs.kardex_type', '', true);
    PERFORM set_config('jbs.kardex_reason', '', true);
    PERFORM set_config('jbs.kardex_ref_type', '', true);
    PERFORM set_config('jbs.kardex_ref_id', '', true);
    PERFORM set_config('jbs.kardex_actor_scope', '', true);

    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.handle_layaway_status_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    item RECORD;
    remaining_reserved INT;
BEGIN
    IF OLD.status = 'active' AND NEW.status IN ('cancelled', 'expired') THEN
        PERFORM set_config('jbs.kardex_layaway_status', NEW.status, true);
        FOR item IN SELECT * FROM layaway_items WHERE layaway_id = NEW.id
        LOOP
            remaining_reserved := item.quantity_reserved - item.quantity_bought;
            IF remaining_reserved > 0 THEN
                UPDATE layaway_items
                SET quantity_reserved = quantity_bought
                WHERE id = item.id;
            END IF;
        END LOOP;
        PERFORM set_config('jbs.kardex_layaway_status', '', true);
    END IF;
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_product_stock_on_layaway_item_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    diff INT;
    current_stock INT;
    prod_name TEXT;
    v_layaway_status TEXT := NULLIF(BTRIM(current_setting('jbs.kardex_layaway_status', true)), '');
    v_type TEXT;
    v_reason TEXT;
    v_scope TEXT;
BEGIN
    IF NEW.quantity_reserved IS DISTINCT FROM OLD.quantity_reserved THEN
        IF NEW.quantity_reserved < NEW.quantity_bought THEN
            RAISE EXCEPTION 'No se puede reducir la cantidad reservada a % porque ya se han comprado % unidades.', NEW.quantity_reserved, NEW.quantity_bought;
        END IF;

        SELECT stock, name INTO current_stock, prod_name
        FROM products WHERE id = NEW.product_id FOR UPDATE;

        IF NOT FOUND THEN
            RETURN NEW;
        END IF;

        IF NEW.quantity_reserved > OLD.quantity_reserved THEN
            diff := NEW.quantity_reserved - OLD.quantity_reserved;
            IF current_stock < diff THEN
                RAISE EXCEPTION 'Stock insuficiente para añadir "%": se requieren %, disponible %.', prod_name, diff, current_stock;
            END IF;

            PERFORM set_config('jbs.kardex_type', 'RESERVA_APARTADO', true);
            PERFORM set_config('jbs.kardex_reason', 'Aumento de reserva en apartado', true);
            PERFORM set_config('jbs.kardex_ref_type', 'layaway', true);
            PERFORM set_config('jbs.kardex_ref_id', NEW.layaway_id::text, true);
            PERFORM set_config('jbs.kardex_actor_scope', CASE WHEN auth.uid() IS NULL THEN 'public' ELSE 'admin' END, true);

            UPDATE products SET stock = stock - diff WHERE id = NEW.product_id;
        ELSIF NEW.quantity_reserved < OLD.quantity_reserved THEN
            diff := OLD.quantity_reserved - NEW.quantity_reserved;
            IF v_layaway_status = 'expired' THEN
              v_type := 'VENCIMIENTO_APARTADO';
              v_reason := 'Liberación por vencimiento de apartado';
              v_scope := CASE WHEN auth.uid() IS NULL THEN 'system' ELSE 'admin' END;
            ELSE
              v_type := 'LIBERACION_APARTADO';
              v_reason := 'Liberación de reserva en apartado';
              v_scope := CASE WHEN auth.uid() IS NULL THEN 'system' ELSE 'admin' END;
            END IF;

            PERFORM set_config('jbs.kardex_type', v_type, true);
            PERFORM set_config('jbs.kardex_reason', v_reason, true);
            PERFORM set_config('jbs.kardex_ref_type', 'layaway', true);
            PERFORM set_config('jbs.kardex_ref_id', NEW.layaway_id::text, true);
            PERFORM set_config('jbs.kardex_actor_scope', v_scope, true);

            UPDATE products SET stock = stock + diff WHERE id = NEW.product_id;
        END IF;

        PERFORM set_config('jbs.kardex_type', '', true);
        PERFORM set_config('jbs.kardex_reason', '', true);
        PERFORM set_config('jbs.kardex_ref_type', '', true);
        PERFORM set_config('jbs.kardex_ref_id', '', true);
        PERFORM set_config('jbs.kardex_actor_scope', '', true);
    END IF;

    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.return_product_stock_on_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    remaining_reserved INT;
BEGIN
    remaining_reserved := OLD.quantity_reserved - OLD.quantity_bought;
    IF remaining_reserved > 0 THEN
        PERFORM set_config('jbs.kardex_type', 'LIBERACION_APARTADO', true);
        PERFORM set_config('jbs.kardex_reason', 'Eliminación de artículo en apartado', true);
        PERFORM set_config('jbs.kardex_ref_type', 'layaway', true);
        PERFORM set_config('jbs.kardex_ref_id', OLD.layaway_id::text, true);
        PERFORM set_config('jbs.kardex_actor_scope', CASE WHEN auth.uid() IS NULL THEN 'system' ELSE 'admin' END, true);

        UPDATE products SET stock = stock + remaining_reserved WHERE id = OLD.product_id;

        PERFORM set_config('jbs.kardex_type', '', true);
        PERFORM set_config('jbs.kardex_reason', '', true);
        PERFORM set_config('jbs.kardex_ref_type', '', true);
        PERFORM set_config('jbs.kardex_ref_id', '', true);
        PERFORM set_config('jbs.kardex_actor_scope', '', true);
    END IF;
    RETURN OLD;
END;
$function$;

-- 13. Inicializar saldo base para los productos existentes sin duplicar
SELECT public.init_kardex_opening_balances();

NOTIFY pgrst, 'reload schema';
COMMIT;
