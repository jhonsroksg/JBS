import { getTegucigalpaDayBounds } from './lib/runner.mjs';

function roundMoney(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

/**
 * Tarea 1 (Solo lectura): Resumen diario de ventas en HNL para un día en America/Tegucigalpa.
 * Excluye eliminados y cancelados de ventas netas; no incluye datos personales (sin PII).
 */
export function buildDailySalesSummary(orders = [], periodKey) {
  const { from, to } = getTegucigalpaDayBounds(periodKey);
  const fromMs = from.getTime();
  const toMs = to.getTime();

  const scoped = (Array.isArray(orders) ? orders : []).filter((o) => {
    if (!o || o.isDeleted) return false;
    const ts = new Date(o.date).getTime();
    return !Number.isNaN(ts) && ts >= fromMs && ts <= toMs;
  });

  const active = scoped.filter((o) => o.status !== 'Cancelado');
  const cancelled = scoped.filter((o) => o.status === 'Cancelado');

  let grossSalesHnl = 0;
  let discountsHnl = 0;
  let returnsHnl = 0;
  let shippingTotalHnl = 0;
  let billedTotalHnl = 0;
  let collectedTotalHnl = 0;
  let pendingTotalHnl = 0;

  for (const o of active) {
    const sub = roundMoney(o.subtotal ?? o.total ?? 0);
    const disc = roundMoney(o.discountAmount ?? 0);
    const ship = roundMoney(o.deliveryCost ?? 0);
    const tot = roundMoney(o.total ?? Math.max(0, sub - disc) + ship);
    const ret = o.status === 'Devuelto'
      ? tot
      : roundMoney(Math.max(0, Number(o.returnedAmount ?? o.returned_amount ?? 0)));
    const netOrderTotal = roundMoney(Math.max(0, tot - ret));

    grossSalesHnl = roundMoney(grossSalesHnl + sub);
    discountsHnl = roundMoney(discountsHnl + disc);
    returnsHnl = roundMoney(returnsHnl + ret);
    shippingTotalHnl = roundMoney(shippingTotalHnl + ship);
    billedTotalHnl = roundMoney(billedTotalHnl + netOrderTotal);

    if (o.status === 'Completado' || o.status === 'Enviado') {
      collectedTotalHnl = roundMoney(collectedTotalHnl + netOrderTotal);
    } else if (o.status === 'Pendiente') {
      pendingTotalHnl = roundMoney(pendingTotalHnl + netOrderTotal);
    }
  }

  const netSalesHnl = roundMoney(Math.max(0, grossSalesHnl - discountsHnl - returnsHnl));
  const cancelledTotalHnl = roundMoney(cancelled.reduce((acc, o) => acc + roundMoney(o.total ?? 0), 0));

  return {
    periodKey,
    timezone: 'America/Tegucigalpa',
    currency: 'HNL',
    activeOrdersCount: active.length,
    cancelledCount: cancelled.length,
    cancelledTotalHnl,
    grossSalesHnl,
    discountsHnl,
    returnsHnl,
    netSalesHnl,
    shippingTotalHnl,
    billedTotalHnl,
    collectedTotalHnl,
    pendingTotalHnl,
  };
}

/**
 * Tarea 2 (Solo lectura): Informe de alertas y reposición de inventario.
 * `product.stock` ya refleja el disponible neto tras reservas de apartados (no resta dos veces).
 * Nunca genera órdenes de compra ni modifica existencias.
 */
export function buildInventoryReplenishmentSummary(
  products = [],
  kardexMovements = [],
  { periodKey, periodDays = 30, leadTimeDays = 7, safetyDays = 3 } = {}
) {
  const { to } = getTegucigalpaDayBounds(periodKey);
  const toMs = to.getTime();
  const fromMs = toMs - Math.max(1, periodDays) * 86400000;

  const netSalesByProduct = new Map();
  for (const mv of kardexMovements || []) {
    if (!mv?.product_id) continue;
    const ts = new Date(mv.created_at).getTime();
    if (Number.isNaN(ts) || ts < fromMs || ts > toMs) continue;
    if (mv.movement_type !== 'VENTA' && mv.movement_type !== 'CANCELACION_PEDIDO') continue;

    const prev = netSalesByProduct.get(mv.product_id) || 0;
    const delta = Number(mv.quantity_delta || 0);
    if (mv.movement_type === 'VENTA' && delta < 0) {
      netSalesByProduct.set(mv.product_id, prev + Math.abs(delta));
    } else if (mv.movement_type === 'CANCELACION_PEDIDO' && delta > 0) {
      netSalesByProduct.set(mv.product_id, Math.max(0, prev - delta));
    }
  }

  let outOfStockCount = 0;
  let belowMinCount = 0;
  let totalSuggestedUnits = 0;
  const alerts = [];

  for (const p of products || []) {
    if (!p || p.deleted) continue;
    const stock = Math.max(0, Math.trunc(Number(p.stock ?? 0)));
    const minStock = Math.max(0, Math.trunc(Number(p.minStock ?? 0)));
    const sold = netSalesByProduct.get(p.id) || 0;
    const dailyDemand = sold / Math.max(1, periodDays);
    const reorderPoint = sold > 0
      ? Math.max(minStock, Math.ceil(dailyDemand * leadTimeDays) + Math.ceil(dailyDemand * safetyDays))
      : minStock;
    const suggestedQty = Math.max(0, reorderPoint - stock);

    let alertLevel = 'OK';
    if (stock === 0) {
      alertLevel = 'AGOTADO';
      outOfStockCount += 1;
    } else if (minStock > 0 && stock <= minStock) {
      alertLevel = 'BAJO_MINIMO';
      belowMinCount += 1;
    }

    if (alertLevel !== 'OK' || suggestedQty > 0) {
      totalSuggestedUnits += suggestedQty;
      alerts.push({
        sku: String(p.sku || ''),
        alertLevel,
        availableStock: stock,
        minStock,
        netUnitsSold: sold,
        suggestedQty,
        estimationStatus: sold > 0 ? 'COMPLETA' : 'INCOMPLETA',
      });
    }
  }

  return {
    periodKey,
    timezone: 'America/Tegucigalpa',
    periodDays,
    leadTimeDays,
    safetyDays,
    totalProductsEvaluated: (products || []).filter((p) => p && !p.deleted).length,
    outOfStockCount,
    belowMinCount,
    alertsCount: alerts.length,
    totalSuggestedUnits,
    alerts,
  };
}
