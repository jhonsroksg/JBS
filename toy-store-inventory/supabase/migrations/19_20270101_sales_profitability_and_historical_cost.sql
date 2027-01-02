-- ============================================================================
-- MIGRACIÓN 19: COSTO HISTÓRICO DE VENTAS Y MÉTRICAS DE RENTABILIDAD (MISIÓN 21)
-- FECHA: 2027-01-01
-- OBJETIVO:
-- 1. Registrar el costo histórico unitario en tabla privada order_item_costs
--    mediante trigger AFTER INSERT en public.orders (sin exponer costPrice en
--    orders.items ni reconstruir pedidos pasados con costos actuales).
-- 2. Soportar devoluciones parciales mediante returned_amount en public.orders.
-- 3. Exponer RPC get_sales_profitability_metrics(timestamptz, timestamptz)
--    restringida en servidor exclusivamente a administradores con MFA (AAL2).
-- ============================================================================

BEGIN;

ALTER TABLE public.orders
ADD COLUMN IF NOT EXISTS returned_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00;

CREATE TABLE IF NOT EXISTS public.order_item_costs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
    product_id UUID,
    sku TEXT,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit_cost NUMERIC(12,2),
    total_cost NUMERIC(12,2),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_order_item_costs_order_id
ON public.order_item_costs (order_id);

ALTER TABLE public.order_item_costs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.order_item_costs FROM PUBLIC;
REVOKE ALL ON TABLE public.order_item_costs FROM anon;
REVOKE ALL ON TABLE public.order_item_costs FROM authenticated;

DROP POLICY IF EXISTS "Admin AAL2 read order_item_costs" ON public.order_item_costs;
CREATE POLICY "Admin AAL2 read order_item_costs"
ON public.order_item_costs
FOR SELECT
TO authenticated
USING (public.is_admin(auth.uid()));

-- Trigger para capturar el costo histórico real al momento de confirmar un pedido nuevo.
-- No reconstruye pedidos pasados ni expone costPrice al cliente comprador.
CREATE OR REPLACE FUNCTION public.capture_order_item_costs_on_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    r_item RECORD;
    v_unit_cost NUMERIC(12,2);
    v_sku TEXT;
BEGIN
    IF NEW.items IS NULL OR jsonb_typeof(NEW.items) <> 'array' THEN
        RETURN NEW;
    END IF;

    FOR r_item IN
        SELECT
            COALESCE(x.product_id, x.id, x."productId")::UUID AS product_id,
            GREATEST(COALESCE(x.quantity, 0)::INT, 0) AS qty,
            COALESCE(x.sku, '') AS item_sku
        FROM jsonb_to_recordset(NEW.items) AS x(id TEXT, product_id TEXT, "productId" TEXT, quantity NUMERIC, sku TEXT)
        WHERE COALESCE(x.product_id, x.id, x."productId") IS NOT NULL
    LOOP
        IF r_item.qty <= 0 THEN
            CONTINUE;
        END IF;

        SELECT
            CASE
                WHEN p."costPrice" IS NOT NULL AND p."costPrice" >= 0 THEN ROUND(p."costPrice"::NUMERIC, 2)
                ELSE NULL
            END,
            COALESCE(NULLIF(r_item.item_sku, ''), p.sku, '')
        INTO v_unit_cost, v_sku
        FROM public.products p
        WHERE p.id = r_item.product_id;

        INSERT INTO public.order_item_costs (
            order_id, product_id, sku, quantity, unit_cost, total_cost
        ) VALUES (
            NEW.id,
            r_item.product_id,
            v_sku,
            r_item.qty,
            v_unit_cost,
            CASE WHEN v_unit_cost IS NOT NULL THEN ROUND(v_unit_cost * r_item.qty, 2) ELSE NULL END
        );
    END LOOP;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_capture_order_item_costs ON public.orders;
CREATE TRIGGER trg_capture_order_item_costs
AFTER INSERT ON public.orders
FOR EACH ROW
EXECUTE FUNCTION public.capture_order_item_costs_on_insert();

-- RPC de métricas de ventas y rentabilidad restringida en servidor a admin AAL2
CREATE OR REPLACE FUNCTION public.get_sales_profitability_metrics(
    p_start TIMESTAMPTZ,
    p_end TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_gross_sales NUMERIC(12,2) := 0.00;
    v_discounts NUMERIC(12,2) := 0.00;
    v_returns NUMERIC(12,2) := 0.00;
    v_net_sales NUMERIC(12,2) := 0.00;
    v_shipping_total NUMERIC(12,2) := 0.00;
    v_billed_total NUMERIC(12,2) := 0.00;
    v_collected_total NUMERIC(12,2) := 0.00;
    v_pending_total NUMERIC(12,2) := 0.00;
    v_active_orders_count INT := 0;
    v_cancelled_count INT := 0;
    v_cancelled_amount NUMERIC(12,2) := 0.00;
    v_avg_ticket NUMERIC(12,2) := 0.00;
    v_total_lines INT := 0;
    v_covered_lines INT := 0;
    v_historical_cost NUMERIC(12,2) := 0.00;
    v_cost_coverage_pct NUMERIC(6,2) := 0.00;
    v_is_margin_available BOOLEAN := FALSE;
    v_gross_profit NUMERIC(12,2) := NULL;
    v_gross_margin_pct NUMERIC(6,2) := NULL;
BEGIN
    IF NOT public.is_admin(auth.uid()) THEN
        RAISE EXCEPTION 'Acceso financiero restringido a administradores con MFA verificado'
            USING ERRCODE = '42501';
    END IF;

    IF p_start IS NULL OR p_end IS NULL OR p_end < p_start THEN
        RAISE EXCEPTION 'Rango de fechas inválido para métricas de rentabilidad';
    END IF;

    WITH scoped AS (
        SELECT
            o.id,
            o.status,
            ROUND(COALESCE(o.subtotal, 0)::NUMERIC, 2) AS subtotal,
            ROUND(COALESCE(o."discountAmount", 0)::NUMERIC, 2)
                + ROUND(
                    CASE
                        WHEN COALESCE(o."adminDiscountValue", 0) > 0 THEN
                            CASE
                                WHEN COALESCE(o."adminDiscountType", 'fixed') = 'percentage'
                                    THEN COALESCE(o.subtotal, 0)::NUMERIC * (o."adminDiscountValue"::NUMERIC / 100.0)
                                ELSE o."adminDiscountValue"::NUMERIC
                            END
                        ELSE 0
                    END, 2
                ) AS total_discount,
            ROUND(
                CASE
                    WHEN o.status = 'Devuelto' THEN COALESCE(o.total, 0)::NUMERIC
                    ELSE GREATEST(COALESCE(o.returned_amount, 0)::NUMERIC, 0)
                END, 2
            ) AS returned_amt,
            ROUND(COALESCE(o."deliveryCost", 0)::NUMERIC, 2) AS delivery_cost,
            ROUND(COALESCE(o.total, 0)::NUMERIC, 2) AS order_total,
            CASE WHEN jsonb_typeof(o.items) = 'array' THEN jsonb_array_length(o.items) ELSE 0 END AS line_count
        FROM public.orders o
        WHERE COALESCE(o."isDeleted", false) = false
          AND o.date >= p_start
          AND o.date <= p_end
    ),
    active_orders AS (
        SELECT * FROM scoped WHERE status IS DISTINCT FROM 'Cancelado'
    ),
    cancelled_orders AS (
        SELECT * FROM scoped WHERE status = 'Cancelado'
    )
    SELECT
        ROUND(COALESCE(SUM(a.subtotal), 0), 2),
        ROUND(COALESCE(SUM(a.total_discount), 0), 2),
        ROUND(COALESCE(SUM(a.returned_amt), 0), 2),
        ROUND(COALESCE(SUM(a.delivery_cost), 0), 2),
        ROUND(COALESCE(SUM(GREATEST(a.order_total - a.returned_amt, 0)), 2), 2),
        ROUND(COALESCE(SUM(CASE WHEN a.status IN ('Completado', 'Enviado') THEN GREATEST(a.order_total - a.returned_amt, 0) ELSE 0 END), 2), 2),
        ROUND(COALESCE(SUM(CASE WHEN a.status = 'Pendiente' THEN GREATEST(a.order_total - a.returned_amt, 0) ELSE 0 END), 2), 2),
        COUNT(*)::INT,
        COALESCE(SUM(a.line_count), 0)::INT
    INTO
        v_gross_sales,
        v_discounts,
        v_returns,
        v_shipping_total,
        v_billed_total,
        v_collected_total,
        v_pending_total,
        v_active_orders_count,
        v_total_lines
    FROM active_orders a;

    SELECT
        COUNT(*)::INT,
        ROUND(COALESCE(SUM(o.total), 0)::NUMERIC, 2)
    INTO v_cancelled_count, v_cancelled_amount
    FROM public.orders o
    WHERE COALESCE(o."isDeleted", false) = false
      AND o.date >= p_start
      AND o.date <= p_end
      AND o.status = 'Cancelado';

    v_net_sales := ROUND(GREATEST(v_gross_sales - v_discounts - v_returns, 0), 2);
    v_avg_ticket := CASE
        WHEN v_active_orders_count > 0 THEN ROUND(v_billed_total / v_active_orders_count, 2)
        ELSE 0.00
    END;

    SELECT
        COUNT(c.id) FILTER (WHERE c.unit_cost IS NOT NULL)::INT,
        ROUND(COALESCE(SUM(c.total_cost) FILTER (WHERE c.unit_cost IS NOT NULL), 0), 2)
    INTO v_covered_lines, v_historical_cost
    FROM public.orders o
    JOIN public.order_item_costs c ON c.order_id = o.id
    WHERE COALESCE(o."isDeleted", false) = false
      AND o.status IS DISTINCT FROM 'Cancelado'
      AND o.date >= p_start
      AND o.date <= p_end;

    IF v_total_lines > 0 THEN
        v_cost_coverage_pct := ROUND((LEAST(v_covered_lines, v_total_lines)::NUMERIC / v_total_lines::NUMERIC) * 100.0, 2);
    ELSE
        v_cost_coverage_pct := 0.00;
    END IF;

    IF v_active_orders_count > 0 AND v_total_lines > 0 AND v_covered_lines >= v_total_lines AND v_net_sales > 0 THEN
        v_is_margin_available := TRUE;
        v_gross_profit := ROUND(v_net_sales - v_historical_cost, 2);
        v_gross_margin_pct := ROUND((v_gross_profit / v_net_sales) * 100.0, 2);
    END IF;

    RETURN jsonb_build_object(
        'currency', 'HNL',
        'timezone', 'America/Tegucigalpa',
        'grossSales', v_gross_sales,
        'discounts', v_discounts,
        'returns', v_returns,
        'netSales', v_net_sales,
        'shippingTotal', v_shipping_total,
        'billedTotal', v_billed_total,
        'collectedTotal', v_collected_total,
        'pendingTotal', v_pending_total,
        'activeOrdersCount', v_active_orders_count,
        'cancelledCount', v_cancelled_count,
        'cancelledAmount', v_cancelled_amount,
        'avgTicket', v_avg_ticket,
        'historicalCost', CASE WHEN v_covered_lines > 0 THEN v_historical_cost ELSE NULL END,
        'costCoveredLines', LEAST(v_covered_lines, v_total_lines),
        'totalLines', v_total_lines,
        'costCoveragePct', v_cost_coverage_pct,
        'isMarginAvailable', v_is_margin_available,
        'grossProfit', v_gross_profit,
        'grossMarginPct', v_gross_margin_pct,
        'netProfitNote', 'No disponible: el sistema no registra gastos operativos.'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_sales_profitability_metrics(TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_sales_profitability_metrics(TIMESTAMPTZ, TIMESTAMPTZ) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_sales_profitability_metrics(TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated;

COMMIT;
