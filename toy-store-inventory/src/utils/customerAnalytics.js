/**
 * Utilidades puras de análisis de clientes, segmentación interna y simulación
 * inactiva de fidelización para JOA BABY SHOP (Misión 23).
 *
 * Reglas obligatorias:
 * - Separación estricta entre clientes registrados (`customer_id` explícito) e
 *   invitados (`customer_id == null`). NUNCA fusiona identidades automáticamente
 *   por coincidencias de nombre, correo o teléfono.
 * - Solo las compras válidas y confirmadas (`Completado` / `Enviado`, no borradas,
 *   descontando devoluciones) suman a frecuencia y gasto confirmado.
 * - Compras canceladas, borradas y apartados/pedidos pendientes quedan excluidos
 *   del gasto confirmado y de la calificación de segmentos.
 * - Fidelización: beneficios reales DESACTIVADOS por defecto (`LOYALTY_BENEFITS_ENABLED = false`),
 *   sin descuentos automáticos, sin campañas y sin inferir consentimiento.
 */

import { roundMoney, resolveOrderFinancials, formatTegucigalpaDate } from './reportExporters.js';

export const LOYALTY_BENEFITS_ENABLED = false;

export const CUSTOMER_SEGMENTS = {
  VIP: 'VIP',
  FREQUENT: 'FRECUENTE',
  NEW: 'NUEVO',
  INACTIVE: 'INACTIVO',
  NO_CONFIRMED: 'SIN_COMPRAS_CONFIRMADAS',
};

export const DEFAULT_SEGMENT_RULES = {
  vipMinOrders: 3,
  vipMinSpendHnl: 2000,
  frequentMinOrders: 2,
  inactiveAfterDays: 90,
};

export const DEFAULT_LOYALTY_SIMULATION_RULES = {
  pointsPer100Hnl: 5,
  minConfirmedOrdersForTier: 2,
  vipTierMinPoints: 100,
};

const CONFIRMED_STATUSES = new Set(['Completado', 'Enviado']);

/**
 * Clasifica un cliente de forma determinística y reproducible según sus compras confirmadas.
 */
export function classifyCustomerSegment(
  { confirmedOrdersCount = 0, confirmedSpend = 0, daysSinceLastPurchase = null },
  rules = DEFAULT_SEGMENT_RULES
) {
  if (confirmedOrdersCount <= 0) {
    return CUSTOMER_SEGMENTS.NO_CONFIRMED;
  }
  if (daysSinceLastPurchase !== null && daysSinceLastPurchase > rules.inactiveAfterDays) {
    return CUSTOMER_SEGMENTS.INACTIVE;
  }
  if (confirmedOrdersCount >= rules.vipMinOrders && confirmedSpend >= rules.vipMinSpendHnl) {
    return CUSTOMER_SEGMENTS.VIP;
  }
  if (confirmedOrdersCount >= rules.frequentMinOrders) {
    return CUSTOMER_SEGMENTS.FREQUENT;
  }
  return CUSTOMER_SEGMENTS.NEW;
}

/**
 * Construye el resumen por cliente registrado (vinculado exclusivamente por `order.customer_id === customer.id`)
 * y separa en un bloque independiente los pedidos de invitados (`!order.customer_id`).
 *
 * @param {Array} customers
 * @param {Array} orders
 * @param {{ now?: Date, segmentRules?: typeof DEFAULT_SEGMENT_RULES }} [options]
 */
export function buildCustomerDirectoryAnalytics(customers = [], orders = [], { now = new Date(), segmentRules = DEFAULT_SEGMENT_RULES } = {}) {
  const validOrders = (Array.isArray(orders) ? orders : []).filter((o) => o && !o.isDeleted);
  const nowMs = now instanceof Date ? now.getTime() : Date.now();

  const ordersByCustomerId = new Map();
  const guestOrders = [];

  for (const order of validOrders) {
    // Regla estricta: solo vincular por customer_id explícito; jamás fusionar por email/teléfono/nombre
    if (order.customer_id) {
      if (!ordersByCustomerId.has(order.customer_id)) {
        ordersByCustomerId.set(order.customer_id, []);
      }
      ordersByCustomerId.get(order.customer_id).push(order);
    } else {
      guestOrders.push(order);
    }
  }

  const enrichedCustomers = (Array.isArray(customers) ? customers : []).map((customer) => {
    const custOrders = (ordersByCustomerId.get(customer.id) || []).slice().sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
    );

    let confirmedOrdersCount = 0;
    let confirmedSpend = 0;
    let pendingOrdersCount = 0;
    let pendingLayawayCount = 0;
    let cancelledOrdersCount = 0;
    let returnedTotal = 0;
    let lastConfirmedDateMs = null;

    for (const o of custOrders) {
      const fin = resolveOrderFinancials(o);
      if (o.status === 'Cancelado') {
        cancelledOrdersCount += 1;
        continue;
      }
      if (o.status === 'Pendiente') {
        pendingOrdersCount += 1;
        if (o.is_layaway_order) pendingLayawayCount += 1;
        continue;
      }

      const returnedAmt = o.status === 'Devuelto'
        ? fin.total
        : roundMoney(Math.max(0, Number(o.returnedAmount ?? o.returned_amount ?? 0)));
      returnedTotal = roundMoney(returnedTotal + returnedAmt);

      if (CONFIRMED_STATUSES.has(o.status)) {
        const netConfirmed = roundMoney(Math.max(0, fin.total - returnedAmt));
        if (netConfirmed > 0) {
          confirmedOrdersCount += 1;
          confirmedSpend = roundMoney(confirmedSpend + netConfirmed);
          const ts = new Date(o.date).getTime();
          if (!Number.isNaN(ts) && (lastConfirmedDateMs === null || ts > lastConfirmedDateMs)) {
            lastConfirmedDateMs = ts;
          }
        }
      }
    }

    const daysSinceLastPurchase = lastConfirmedDateMs !== null
      ? Math.max(0, Math.floor((nowMs - lastConfirmedDateMs) / 86400000))
      : null;

    const segment = classifyCustomerSegment(
      { confirmedOrdersCount, confirmedSpend, daysSinceLastPurchase },
      segmentRules
    );

    const averageOrderValue = confirmedOrdersCount > 0
      ? roundMoney(confirmedSpend / confirmedOrdersCount)
      : 0;

    return {
      ...customer,
      identityType: 'registered',
      ordersHistory: custOrders,
      totalLinkedOrders: custOrders.length,
      confirmedOrdersCount,
      confirmedSpend,
      averageOrderValue,
      returnedTotal,
      pendingOrdersCount,
      pendingLayawayCount,
      cancelledOrdersCount,
      lastPurchaseDate: lastConfirmedDateMs !== null ? new Date(lastConfirmedDateMs).toISOString() : null,
      lastPurchaseLabel: lastConfirmedDateMs !== null ? formatTegucigalpaDate(lastConfirmedDateMs) : 'Sin compras confirmadas',
      daysSinceLastPurchase,
      segment,
    };
  });

  // Resumen aislado de invitados (sin vincular ni fusionar con clientes registrados)
  let guestConfirmedCount = 0;
  let guestConfirmedSpend = 0;
  for (const o of guestOrders) {
    if (!CONFIRMED_STATUSES.has(o.status)) continue;
    const fin = resolveOrderFinancials(o);
    const returnedAmt = roundMoney(Math.max(0, Number(o.returnedAmount ?? o.returned_amount ?? 0)));
    const netConfirmed = roundMoney(Math.max(0, fin.total - returnedAmt));
    if (netConfirmed > 0) {
      guestConfirmedCount += 1;
      guestConfirmedSpend = roundMoney(guestConfirmedSpend + netConfirmed);
    }
  }

  return {
    customers: enrichedCustomers,
    guestSummary: {
      identityType: 'guest',
      totalGuestOrders: guestOrders.length,
      confirmedGuestOrders: guestConfirmedCount,
      confirmedGuestSpend: guestConfirmedSpend,
    },
  };
}

/**
 * Simulador puro e inactivo de reglas de fidelización.
 * NO aplica descuentos reales, NO dispara campañas y NO infiere consentimiento.
 */
export function simulateLoyaltyProgram(
  customerMetrics,
  rules = DEFAULT_LOYALTY_SIMULATION_RULES,
  { explicitConsent = false } = {}
) {
  const confirmedSpend = Math.max(0, Number(customerMetrics?.confirmedSpend || 0));
  const confirmedOrders = Math.max(0, Number(customerMetrics?.confirmedOrdersCount || 0));

  const simulatedPoints = Math.floor(confirmedSpend / 100) * rules.pointsPer100Hnl;
  let simulatedTier = 'BASE';
  if (confirmedOrders >= rules.minConfirmedOrdersForTier && simulatedPoints >= rules.vipTierMinPoints) {
    simulatedTier = 'ORO_SIMULADO';
  } else if (confirmedOrders >= rules.minConfirmedOrdersForTier) {
    simulatedTier = 'PLATA_SIMULADO';
  }

  return {
    enabled: LOYALTY_BENEFITS_ENABLED,
    rewardApplied: false,
    discountGrantedHnl: 0,
    consentConfirmed: Boolean(explicitConsent),
    canEnrollWithoutConsent: false,
    simulatedPoints,
    simulatedTier,
    note: 'Beneficios desactivados: requiere definición comercial y consentimiento explícito del cliente.',
  };
}
