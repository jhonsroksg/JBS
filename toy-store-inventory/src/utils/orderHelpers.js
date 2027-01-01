/**
 * Funciones puras, cálculos, filtros y utilidades de formato para la pantalla de Pedidos.
 * Mantiene paridad exacta con la lógica original de Orders.jsx.
 */

import { getTegucigalpaDateISO, parseTegucigalpaBoundary } from './reportExporters.js';

export const SYSTEM_ORDER_STATUSES = ['Pendiente', 'Enviado', 'Completado', 'Cancelado'];

export const ORDER_INPUT_STYLE = {
  width: '100%',
  background: 'rgba(0,0,0,0.2)',
  border: '1px solid var(--border-color)',
  color: 'var(--text-primary)',
  padding: '10px 12px',
  borderRadius: '8px',
  outline: 'none',
  boxSizing: 'border-box',
};

export function getAvailableOrderStatuses(current, statuses = []) {
  const choices = new Set(SYSTEM_ORDER_STATUSES);
  for (const { name } of statuses) {
    if (
      name?.trim() &&
      name === name.trim() &&
      !SYSTEM_ORDER_STATUSES.some((status) => status.toLowerCase() === name.toLowerCase())
    ) {
      choices.add(name);
    }
  }
  return [...choices].filter(
    (name) => current !== 'Cancelado' || ['Cancelado', 'Pendiente'].includes(name)
  );
}

export function getDisplayId(order) {
  if (!order) return '';
  if (order.order_id_custom) return order.order_id_custom;
  if (order.order_number) {
    return String(order.order_number).startsWith('JBS')
      ? order.order_number
      : `JBS-${String(order.order_number).padStart(5, '0')}`;
  }
  return order.id && typeof order.id === 'string' && order.id.includes('-')
    ? order.id.split('-')[0].toUpperCase()
    : order.id || 'N/A';
}

export function calculateTotalItems(items) {
  if (!items) return 0;
  return items.reduce(
    (acc, item) =>
      acc + item.quantity * Number(item.price ?? (item.product?.discountPrice || item.product?.sellingPrice || 0)),
    0
  );
}

export function getDeliveryCost(methodId, deliveryMethods = []) {
  if (!methodId) return 0;
  const method = deliveryMethods.find((m) => m.id === methodId);
  return method ? Number(method.cost) : 0;
}

export function getDeliveryName(methodId, deliveryMethods = []) {
  if (!methodId) return '';
  const method = deliveryMethods.find((m) => m.id === methodId);
  return method ? method.name : '';
}

export function calculateOrderTotals(
  items,
  methodId,
  deliveryMethods = [],
  coupon = null,
  adminDiscVal = 0,
  adminDiscType = 'fixed'
) {
  const sub = calculateTotalItems(items);
  let couponDiscount = 0;
  if (coupon) {
    if (coupon.discountType === 'percentage') couponDiscount = sub * (coupon.discountValue / 100);
    else couponDiscount = coupon.discountValue;
  }

  let adminDiscount = 0;
  const val = Number(adminDiscVal || 0);
  if (adminDiscType === 'percentage') adminDiscount = sub * (val / 100);
  else adminDiscount = val;

  const totalDiscount = couponDiscount + adminDiscount;

  return {
    subtotal: sub,
    discountAmount: couponDiscount,
    adminDiscountAmount: adminDiscount,
    total: Math.max(0, sub - totalDiscount) + getDeliveryCost(methodId, deliveryMethods),
  };
}

export function applyOrderDateFilter(list, dateFilter, customDateStart, customDateEnd, now = new Date()) {
  if (dateFilter === 'all') return list;
  const todayIso = getTegucigalpaDateISO(now);
  const todayStart = parseTegucigalpaBoundary(todayIso, 'start');
  let from;
  if (dateFilter === 'week') {
    from = new Date(todayStart.getTime() - 7 * 86400000);
  } else if (dateFilter === 'biweek') {
    from = new Date(todayStart.getTime() - 15 * 86400000);
  } else if (dateFilter === 'month') {
    from = parseTegucigalpaBoundary(`${todayIso.slice(0, 7)}-01`, 'start');
  } else if (dateFilter === 'custom') {
    const f = parseTegucigalpaBoundary(customDateStart, 'start');
    const t = parseTegucigalpaBoundary(customDateEnd, 'end');
    return list.filter((o) => {
      const d = new Date(o.date);
      return d >= f && d <= t;
    });
  }
  return list.filter((o) => new Date(o.date) >= from);
}

export function partitionOrdersByTab(orders = []) {
  const all = orders.filter((o) => !o.isDeleted);
  const active = orders.filter(
    (o) => !o.isDeleted && o.status !== 'Enviado' && o.status !== 'Completado' && o.status !== 'Cancelado'
  );
  const shipped = orders.filter((o) => !o.isDeleted && o.status === 'Enviado');
  const completed = orders.filter((o) => !o.isDeleted && o.status === 'Completado');
  const cancelled = orders.filter((o) => !o.isDeleted && o.status === 'Cancelado');
  const deleted = orders.filter((o) => o.isDeleted);
  return { all, active, shipped, completed, cancelled, deleted };
}

export function getFilteredOrders(
  orders,
  { activeTab = 'all', dateFilter = 'all', customDateStart = '', customDateEnd = '', searchTerm = '', now = new Date() }
) {
  const partitions = partitionOrdersByTab(orders);
  const baseOrders = partitions[activeTab] || [];
  let displayOrders = applyOrderDateFilter(baseOrders, dateFilter, customDateStart, customDateEnd, now);

  if (searchTerm) {
    const term = searchTerm.toLowerCase();
    displayOrders = displayOrders.filter((o) => {
      const idStr = (o.order_id_custom || o.order_number || o.id || '').toString().toLowerCase();
      const nameStr = (o.customerName || '').toLowerCase();
      const phoneStr = (o.customerPhone || '').toLowerCase();
      return idStr.includes(term) || nameStr.includes(term) || phoneStr.includes(term);
    });
  }
  return displayOrders;
}

export function buildWhatsAppOrderUrl(order, deliveryMethods = []) {
  if (!order?.customerPhone) return null;
  let phone = order.customerPhone.replace(/\D/g, '');
  if (!phone.startsWith('504') && phone.length === 8) {
    phone = `504${phone}`;
  }

  const orderId = getDisplayId(order);
  const fmtMoney = (n) =>
    Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  let itemsText = 'Sin detalle de artículos';
  if (order.items && order.items.length > 0) {
    itemsText = order.items
      .map((item) => {
        const price = Number(item.product?.discountPrice || item.product?.sellingPrice || 0);
        return `*${item.product?.name || 'Producto'}*\n  Cant: ${item.quantity} x L. ${fmtMoney(price)} = *L. ${fmtMoney(item.quantity * price)}*`;
      })
      .join('\n\n');
  }

  const delName = getDeliveryName(order.deliveryMethodId, deliveryMethods);
  const delCost = getDeliveryCost(order.deliveryMethodId, deliveryMethods);
  const deliveryText = order.deliveryMethodId ? `\n- Tipo: ${delName} (L. ${fmtMoney(delCost)})` : '';
  const paymentInfo = order.paymentMethod ? `\n- Pago: ${order.paymentMethod}` : '';
  const adminDisc = calculateOrderTotals(
    order.items,
    order.deliveryMethodId,
    deliveryMethods,
    order.coupon,
    order.adminDiscountValue,
    order.adminDiscountType
  ).adminDiscountAmount;

  const messageText = `*Detalles del Pedido #${orderId}*

*Cliente*
- ${order.customerName}
- ${order.customerEmail || 'N/A'}
- ${order.customerPhone || 'N/A'}

*Despacho*
- ${order.customerAddress || 'N/A'}${deliveryText}${paymentInfo}

*Artículos*
${itemsText}

*Subtotal:* L. ${fmtMoney(calculateTotalItems(order.items))}
${order.coupon ? `*Cupón (${order.coupon.code}):* - L. ${fmtMoney(order.discountAmount || 0)}\n` : ''}${order.adminDiscountValue > 0 ? `*Descuento Admin:* - L. ${fmtMoney(adminDisc)}\n` : ''}*Envío:* L. ${fmtMoney(delCost)}
*Total a Pagar:* L. ${fmtMoney(order.total)}

*Estado del Pedido:* ${order.status}`;

  return `https://wa.me/${phone}?text=${encodeURIComponent(messageText)}`;
}
