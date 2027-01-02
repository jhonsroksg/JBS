/**
 * Motor puro de métricas de Ventas y Rentabilidad para JOA BABY SHOP (Misión 21).
 *
 * Reglas contables obligatorias:
 * - Moneda: HNL (Lempiras) con redondeo consistente a 2 decimales (`roundMoney`).
 * - Zona horaria: America/Tegucigalpa (UTC-6 sin DST).
 * - Excluye pedidos eliminados (`isDeleted`) y cancelados (`Cancelado`) de ventas netas,
 *   facturado, cobrado, pendiente y ticket promedio.
 * - No duplica abonos de apartados (los pagos reales entran vía `orders`, las reservas
 *   en `layaways` se reportan por separado).
 * - Costo histórico: solo utiliza costos históricos registrados por renglón; jamás
 *   reconstruye el pasado con `products.costPrice` actual. Si falta cobertura (< 100 %),
 *   `isMarginAvailable` es `false` y `grossProfit` / `grossMarginPct` retornan `null`.
 * - No calcula ni presenta Utilidad Neta al no existir registro de gastos operativos.
 */

import {
  roundMoney,
  getTegucigalpaDateISO,
  parseTegucigalpaBoundary,
  resolveOrderFinancials,
  getHistoricalItemPrice,
} from './reportExporters.js';

export const PROFITABILITY_CURRENCY = 'HNL';
export const PROFITABILITY_TIMEZONE = 'America/Tegucigalpa';

/**
 * Verifica en cliente si el perfil actual tiene autorización para ver costos y márgenes.
 * La restricción definitiva se aplica en servidor mediante `get_sales_profitability_metrics`.
 * @param {{ role?: string, mfaLevel?: string, hasMfaEnrolled?: boolean }} authState
 * @returns {boolean}
 */
export function canViewFinancialProfitability(authState = {}) {
  const { role, mfaLevel, hasMfaEnrolled } = authState || {};
  if (role !== 'admin') return false;
  if (hasMfaEnrolled && mfaLevel !== 'aal2') return false;
  return true;
}

/**
 * Calcula los límites [from, to] de un período en America/Tegucigalpa (UTC-6 fijo).
 * @param {'week'|'month'|'quarter'|'year'|'custom'} period
 * @param {{ customStart?: string, customEnd?: string, now?: Date }} [options]
 * @returns {{ from: Date, to: Date, startIso: string, endIso: string }}
 */
export function getTegucigalpaPeriodBounds(period, { customStart, customEnd, now = new Date() } = {}) {
  const todayIso = getTegucigalpaDateISO(now);
  const [yearStr, monthStr, dayStr] = todayIso.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr); // 1-12
  const day = Number(dayStr);

  if (period === 'custom' && customStart && customEnd) {
    return {
      from: parseTegucigalpaBoundary(customStart, 'start'),
      to: parseTegucigalpaBoundary(customEnd, 'end'),
      startIso: customStart,
      endIso: customEnd,
    };
  }

  let startIso = todayIso;
  if (period === 'week') {
    // Día de la semana en Tegucigalpa (0=Dom..6=Sáb) usando UTC sobre fecha calendario
    const calUtc = new Date(Date.UTC(year, month - 1, day));
    const dow = calUtc.getUTCDay();
    calUtc.setUTCDate(calUtc.getUTCDate() - dow);
    startIso = calUtc.toISOString().slice(0, 10);
  } else if (period === 'month') {
    startIso = `${yearStr}-${monthStr}-01`;
  } else if (period === 'quarter') {
    const qStart = new Date(Date.UTC(year, month - 1 - 2, 1));
    startIso = qStart.toISOString().slice(0, 10);
  } else if (period === 'year') {
    startIso = `${yearStr}-01-01`;
  }

  return {
    from: parseTegucigalpaBoundary(startIso, 'start'),
    to: parseTegucigalpaBoundary(todayIso, 'end'),
    startIso,
    endIso: todayIso,
  };
}

/**
 * Filtra pedidos dentro de un rango [from, to] excluyendo borrados (`isDeleted`).
 * @param {Array} orders
 * @param {Date} from
 * @param {Date} to
 * @returns {Array}
 */
export function filterOrdersInRange(orders = [], from, to) {
  if (!Array.isArray(orders)) return [];
  const fromMs = from instanceof Date ? from.getTime() : -Infinity;
  const toMs = to instanceof Date ? to.getTime() : Infinity;
  return orders.filter((o) => {
    if (!o || o.isDeleted) return false;
    const t = new Date(o.date).getTime();
    if (Number.isNaN(t)) return false;
    return t >= fromMs && t <= toMs;
  });
}

/**
 * Extrae el costo histórico unitario de una línea de pedido si y solo si fue registrado
 * históricamente (en `historicalCostsByOrder` o en la propia línea). Nunca consulta catálogo actual.
 * @param {object} item
 * @param {Map<string, number>|null} orderCostMap
 * @returns {number|null}
 */
function resolveHistoricalUnitCost(item, orderCostMap) {
  const rawInline = item?.historicalUnitCost ?? item?.historical_unit_cost ?? item?.unit_cost;
  if (rawInline !== undefined && rawInline !== null && rawInline !== '' && Number.isFinite(Number(rawInline)) && Number(rawInline) >= 0) {
    return roundMoney(rawInline);
  }
  if (orderCostMap) {
    const prodId = item?.productId || item?.product_id || item?.product?.id || item?.id;
    if (prodId && orderCostMap.has(prodId)) {
      const mapped = orderCostMap.get(prodId);
      if (mapped !== null && mapped !== undefined && Number.isFinite(Number(mapped)) && Number(mapped) >= 0) {
        return roundMoney(mapped);
      }
    }
  }
  return null;
}

/**
 * Calcula los indicadores de ventas y rentabilidad en HNL para un conjunto de pedidos en período.
 *
 * @param {Array} ordersInPeriod - Pedidos ya acotados al rango (puede incluir Cancelados; los excluye internamente).
 * @param {{ historicalCostRows?: Array<{ order_id: string, product_id: string, unit_cost: number|null }>, includeCostMetrics?: boolean }} [options]
 */
export function computeSalesProfitabilityMetrics(ordersInPeriod = [], { historicalCostRows = [], includeCostMetrics = false } = {}) {
  const validOrders = (Array.isArray(ordersInPeriod) ? ordersInPeriod : []).filter((o) => o && !o.isDeleted);
  const activeOrders = validOrders.filter((o) => o.status !== 'Cancelado');
  const cancelledOrders = validOrders.filter((o) => o.status === 'Cancelado');

  // Indexar costos históricos por order_id -> Map(product_id -> unit_cost)
  const costsByOrder = new Map();
  if (includeCostMetrics && Array.isArray(historicalCostRows)) {
    for (const row of historicalCostRows) {
      if (!row?.order_id || !row?.product_id) continue;
      if (!costsByOrder.has(row.order_id)) costsByOrder.set(row.order_id, new Map());
      costsByOrder.get(row.order_id).set(row.product_id, row.unit_cost);
    }
  }

  let grossSales = 0;
  let discounts = 0;
  let returns = 0;
  let netSales = 0;
  let shippingTotal = 0;
  let billedTotal = 0;
  let collectedTotal = 0;
  let pendingTotal = 0;
  let layawayOrdersCount = 0;
  let layawayOrdersTotal = 0;

  let totalLines = 0;
  let costCoveredLines = 0;
  let historicalCostAccum = 0;

  for (const order of activeOrders) {
    const fin = resolveOrderFinancials(order);
    const returnedAmt = order.status === 'Devuelto'
      ? fin.total
      : roundMoney(Math.max(0, Number(order.returnedAmount ?? order.returned_amount ?? 0)));

    const orderBilledNet = roundMoney(Math.max(0, fin.total - returnedAmt));

    grossSales = roundMoney(grossSales + fin.subtotal);
    discounts = roundMoney(discounts + fin.couponDiscount + fin.adminDiscount);
    returns = roundMoney(returns + returnedAmt);
    netSales = roundMoney(netSales + Math.max(0, roundMoney(
      fin.subtotal - fin.couponDiscount - fin.adminDiscount - returnedAmt
    )));
    shippingTotal = roundMoney(shippingTotal + fin.deliveryCost);
    billedTotal = roundMoney(billedTotal + orderBilledNet);

    if (order.status === 'Completado' || order.status === 'Enviado') {
      collectedTotal = roundMoney(collectedTotal + orderBilledNet);
    } else if (order.status === 'Pendiente') {
      pendingTotal = roundMoney(pendingTotal + orderBilledNet);
    }

    if (order.is_layaway_order) {
      layawayOrdersCount += 1;
      layawayOrdersTotal = roundMoney(layawayOrdersTotal + orderBilledNet);
    }

    const items = Array.isArray(order.items) ? order.items : [];
    const orderCostMap = costsByOrder.get(order.id) || null;
    for (const item of items) {
      const qty = Math.max(0, Number(item?.quantity || 0));
      if (qty <= 0) continue;
      totalLines += 1;
      if (includeCostMetrics) {
        const unitCost = resolveHistoricalUnitCost(item, orderCostMap);
        if (unitCost !== null) {
          costCoveredLines += 1;
          historicalCostAccum = roundMoney(historicalCostAccum + roundMoney(unitCost * qty));
        }
      }
    }
  }

  const cancelledAmount = roundMoney(
    cancelledOrders.reduce((acc, o) => acc + resolveOrderFinancials(o).total, 0)
  );

  const activeOrdersCount = activeOrders.length;
  const avgTicket = activeOrdersCount > 0 ? roundMoney(billedTotal / activeOrdersCount) : 0;

  const baseResult = {
    currency: PROFITABILITY_CURRENCY,
    timezone: PROFITABILITY_TIMEZONE,
    grossSales,
    discounts,
    returns,
    netSales,
    shippingTotal,
    billedTotal,
    collectedTotal,
    pendingTotal,
    activeOrdersCount,
    cancelledCount: cancelledOrders.length,
    cancelledAmount,
    layawayOrdersCount,
    layawayOrdersTotal,
    avgTicket,
    netProfitNote: 'No disponible: el sistema no registra gastos operativos.',
  };

  if (!includeCostMetrics) {
    return baseResult;
  }

  const costCoveragePct = totalLines > 0
    ? roundMoney((costCoveredLines / totalLines) * 100)
    : 0;

  const isMarginAvailable = activeOrdersCount > 0 && totalLines > 0 && costCoveredLines === totalLines && netSales > 0;
  const grossProfit = isMarginAvailable ? roundMoney(netSales - historicalCostAccum) : null;
  const grossMarginPct = isMarginAvailable ? roundMoney((grossProfit / netSales) * 100) : null;

  return {
    ...baseResult,
    historicalCost: costCoveredLines > 0 ? historicalCostAccum : null,
    costCoveredLines,
    totalLines,
    costCoveragePct,
    isMarginAvailable,
    grossProfit,
    grossMarginPct,
  };
}

/**
 * Calcula Top Productos usando únicamente pedidos activos (no cancelados, no borrados)
 * y respetando el precio histórico de venta por renglón.
 * @param {Array} ordersInPeriod
 * @param {number} [limit]
 */
export function computeTopProducts(ordersInPeriod = [], limit = 5) {
  const map = {};
  for (const o of ordersInPeriod || []) {
    if (!o || o.isDeleted || o.status === 'Cancelado') continue;
    for (const item of o.items || []) {
      const id = item.productId || item.product_id || item.product?.id || item.product?.name;
      if (!id) continue;
      const qty = Number(item.quantity || 0);
      const unitPrice = getHistoricalItemPrice(item);
      if (!map[id]) {
        map[id] = { name: item.name || item.product?.name || 'Producto', qty: 0, revenue: 0 };
      }
      map[id].qty += qty;
      map[id].revenue = roundMoney(map[id].revenue + roundMoney(unitPrice * qty));
    }
  }
  return Object.values(map)
    .sort((a, b) => b.qty - a.qty || b.revenue - a.revenue)
    .slice(0, limit);
}
