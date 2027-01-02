/**
 * Motor puro de alertas de inventario, rotación y sugerencias explicables de reposición (Misión 22).
 *
 * Principios obligatorios:
 * - Solo lectura / recomendación: NUNCA genera órdenes de compra ni modifica existencias.
 * - `product.stock` en JBS ya descuenta las reservas activas de apartados (`reserve_product_stock`),
 *   por lo que NO se vuelven a restar reservas sobre `stock`.
 * - Si faltan datos históricos suficientes o parámetros explícitos (plazo de entrega / seguridad),
 *   marca `estimationStatus = 'INCOMPLETA'` y explica exactamente qué falta.
 */

export const ALERT_LEVELS = {
  OUT_OF_STOCK: 'AGOTADO',
  BELOW_MIN: 'BAJO_MINIMO',
  STOCKOUT_RISK: 'RIESGO_QUIEBRE',
  OK: 'OK',
};

function round2(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

/**
 * Calcula las unidades vendidas netas por producto a partir de movimientos de Kardex en un período.
 * - Suma salidas de `VENTA` (`-quantity_delta`)
 * - Resta devoluciones/reversiones de `CANCELACION_PEDIDO` (`quantity_delta`)
 * - No suma reservas de apartado (`RESERVA_APARTADO`) como venta hasta que se confirmen.
 *
 * @param {Array} kardexMovements
 * @param {{ from?: Date|null, to?: Date|null }} [window]
 * @returns {Map<string, { netUnitsSold: number, salesMovements: number, earliestMovementAt: number|null }>}
 */
export function aggregateNetSalesFromKardex(kardexMovements = [], { from = null, to = null } = {}) {
  const fromMs = from instanceof Date ? from.getTime() : -Infinity;
  const toMs = to instanceof Date ? to.getTime() : Infinity;
  const byProduct = new Map();

  for (const mv of kardexMovements || []) {
    if (!mv?.product_id) continue;
    const ts = mv.created_at ? new Date(mv.created_at).getTime() : NaN;
    if (Number.isNaN(ts) || ts < fromMs || ts > toMs) continue;

    const type = mv.movement_type;
    if (type !== 'VENTA' && type !== 'CANCELACION_PEDIDO') continue;

    const delta = Number(mv.quantity_delta || 0);
    if (!Number.isFinite(delta)) continue;

    if (!byProduct.has(mv.product_id)) {
      byProduct.set(mv.product_id, {
        netUnitsSold: 0,
        salesMovements: 0,
        earliestMovementAt: null,
      });
    }

    const entry = byProduct.get(mv.product_id);
    if (type === 'VENTA' && delta < 0) {
      entry.netUnitsSold += Math.abs(delta);
      entry.salesMovements += 1;
      if (entry.earliestMovementAt === null || ts < entry.earliestMovementAt) {
        entry.earliestMovementAt = ts;
      }
    } else if (type === 'CANCELACION_PEDIDO' && delta > 0) {
      entry.netUnitsSold = Math.max(0, entry.netUnitsSold - delta);
    }
  }

  return byProduct;
}

/**
 * Evalúa alerta, rotación y sugerencia explicable de reposición para un producto.
 *
 * @param {object} product - Producto con `id`, `sku`, `name`, `stock` (ya neto de reservas), `minStock`.
 * @param {{
 *   netUnitsSold?: number,
 *   salesMovements?: number,
 *   historySpanDays?: number,
 *   periodDays?: number,
 *   leadTimeDays?: number|null,
 *   safetyDays?: number|null,
 *   minHistoryDays?: number
 * }} [params]
 */
export function evaluateProductReplenishment(product, params = {}) {
  const availableStock = Math.max(0, Math.trunc(Number(product?.stock ?? 0)));
  const minStock = Math.max(0, Math.trunc(Number(product?.minStock ?? 0)));
  const periodDays = Math.max(1, Math.trunc(Number(params.periodDays ?? 30)));
  const netUnitsSold = Math.max(0, Number(params.netUnitsSold ?? 0));
  const salesMovements = Math.max(0, Math.trunc(Number(params.salesMovements ?? 0)));
  const minHistoryDays = Math.max(1, Math.trunc(Number(params.minHistoryDays ?? 14)));
  const historySpanDays = Math.max(0, Number(params.historySpanDays ?? periodDays));

  const hasValidLeadTime =
    params.leadTimeDays !== null &&
    params.leadTimeDays !== undefined &&
    params.leadTimeDays !== '' &&
    Number.isFinite(Number(params.leadTimeDays)) &&
    Number(params.leadTimeDays) >= 0;
  const leadTimeDays = hasValidLeadTime ? Math.trunc(Number(params.leadTimeDays)) : null;

  const hasValidSafetyDays =
    params.safetyDays !== null &&
    params.safetyDays !== undefined &&
    params.safetyDays !== '' &&
    Number.isFinite(Number(params.safetyDays)) &&
    Number(params.safetyDays) >= 0;
  const safetyDays = hasValidSafetyDays ? Math.trunc(Number(params.safetyDays)) : null;

  const dailyDemand = round2(netUnitsSold / periodDays);
  const averageStockBase = Math.max(1, round2((availableStock + netUnitsSold) / 2));
  const rotationRate = round2(netUnitsSold / averageStockBase);
  const daysOfCover = dailyDemand > 0 ? round2(availableStock / dailyDemand) : null;

  // Determinar si hay datos y parámetros suficientes para una estimación completa
  const missingReasons = [];
  if (historySpanDays < minHistoryDays) {
    missingReasons.push(`historial menor a ${minHistoryDays} días (${Math.floor(historySpanDays)} d)`);
  }
  if (netUnitsSold <= 0 || salesMovements === 0) {
    missingReasons.push(`sin ventas netas en los últimos ${periodDays} días`);
  }
  if (!hasValidLeadTime) {
    missingReasons.push('plazo de entrega no definido');
  }
  if (!hasValidSafetyDays) {
    missingReasons.push('días de stock de seguridad no definidos');
  }

  const isComplete = missingReasons.length === 0;
  const estimationStatus = isComplete ? 'COMPLETA' : 'INCOMPLETA';

  let safetyStock = null;
  let reorderPoint;
  let suggestedQty;
  let explanation;

  if (isComplete) {
    safetyStock = Math.ceil(dailyDemand * safetyDays);
    const leadDemand = Math.ceil(dailyDemand * leadTimeDays);
    reorderPoint = Math.max(minStock, leadDemand + safetyStock);
    suggestedQty = Math.max(0, reorderPoint - availableStock);
    explanation =
      `Demanda ${dailyDemand}/día (${netUnitsSold} uds / ${periodDays} d) × plazo ${leadTimeDays} d (${leadDemand}) + seguridad ${safetyDays} d (${safetyStock}) = punto ${reorderPoint} (mín. ${minStock}); disponible neto ${availableStock} → sugerir ${suggestedQty} uds.`;
  } else {
    // Fallback transparente basado únicamente en mínimo configurado
    reorderPoint = minStock;
    suggestedQty = minStock > availableStock ? minStock - availableStock : 0;
    explanation =
      `Estimación incompleta (${missingReasons.join('; ')}). ` +
      (suggestedQty > 0
        ? `Referencia por mínimo configurado (${minStock} - ${availableStock} = ${suggestedQty} uds).`
        : `Sin sugerencia automática; stock disponible neto: ${availableStock}, mínimo: ${minStock}.`);
  }

  let alertLevel = ALERT_LEVELS.OK;
  if (availableStock === 0) {
    alertLevel = ALERT_LEVELS.OUT_OF_STOCK;
  } else if (minStock > 0 && availableStock <= minStock) {
    alertLevel = ALERT_LEVELS.BELOW_MIN;
  } else if (isComplete && daysOfCover !== null && daysOfCover <= (leadTimeDays + safetyDays)) {
    alertLevel = ALERT_LEVELS.STOCKOUT_RISK;
  }

  return {
    productId: product?.id || '',
    sku: product?.sku || '',
    name: product?.name || 'Producto',
    availableStock,
    minStock,
    periodDays,
    netUnitsSold,
    dailyDemand,
    rotationRate,
    daysOfCover,
    leadTimeDays,
    safetyDays,
    safetyStock,
    reorderPoint,
    suggestedQty,
    alertLevel,
    estimationStatus,
    incompleteReasons: missingReasons,
    explanation,
  };
}

/**
 * Genera el análisis completo de alertas, rotación y reposición para el catálogo activo.
 * Ordena por severidad de alerta (AGOTADO -> BAJO_MINIMO -> RIESGO_QUIEBRE -> OK) y cantidad sugerida.
 */
export function buildReplenishmentReport(products = [], kardexMovements = [], options = {}) {
  const periodDays = Math.max(1, Math.trunc(Number(options.periodDays ?? 30)));
  const now = options.now instanceof Date ? options.now : new Date();
  const from = new Date(now.getTime() - periodDays * 86400000);
  const salesMap = aggregateNetSalesFromKardex(kardexMovements, { from, to: now });

  const severityRank = {
    [ALERT_LEVELS.OUT_OF_STOCK]: 0,
    [ALERT_LEVELS.BELOW_MIN]: 1,
    [ALERT_LEVELS.STOCKOUT_RISK]: 2,
    [ALERT_LEVELS.OK]: 3,
  };

  const rows = (products || [])
    .filter((p) => p && !p.deleted)
    .map((p) => {
      const stats = salesMap.get(p.id) || { netUnitsSold: 0, salesMovements: 0, earliestMovementAt: null };
      const historySpanDays =
        options.historySpanDays !== undefined
          ? options.historySpanDays
          : stats.earliestMovementAt !== null
            ? (now.getTime() - stats.earliestMovementAt) / 86400000
            : 0;

      return evaluateProductReplenishment(p, {
        netUnitsSold: stats.netUnitsSold,
        salesMovements: stats.salesMovements,
        historySpanDays,
        periodDays,
        leadTimeDays: options.leadTimeDays,
        safetyDays: options.safetyDays,
        minHistoryDays: options.minHistoryDays ?? 14,
      });
    })
    .sort((a, b) => {
      const sevDiff = severityRank[a.alertLevel] - severityRank[b.alertLevel];
      if (sevDiff !== 0) return sevDiff;
      return b.suggestedQty - a.suggestedQty || b.netUnitsSold - a.netUnitsSold;
    });

  const summary = {
    totalProducts: rows.length,
    outOfStockCount: rows.filter((r) => r.alertLevel === ALERT_LEVELS.OUT_OF_STOCK).length,
    belowMinCount: rows.filter((r) => r.alertLevel === ALERT_LEVELS.BELOW_MIN).length,
    stockoutRiskCount: rows.filter((r) => r.alertLevel === ALERT_LEVELS.STOCKOUT_RISK).length,
    withSuggestionCount: rows.filter((r) => r.suggestedQty > 0).length,
    incompleteCount: rows.filter((r) => r.estimationStatus === 'INCOMPLETA').length,
  };

  return { rows, summary };
}
