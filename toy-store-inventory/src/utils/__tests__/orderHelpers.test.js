import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWhatsAppOrderUrl,
  calculateOrderTotals,
  calculateTotalItems,
  getAvailableOrderStatuses,
  getDisplayId,
  getFilteredOrders,
} from '../orderHelpers.js';

const deliveryMethods = [
  { id: 'd1', name: 'Envío Local', cost: 50 },
  { id: 'd2', name: 'Tienda', cost: 0 },
];

const sampleOrders = [
  { id: '1', order_number: 7, date: '2026-12-30T10:00:00', customerName: 'Ana Pérez', customerPhone: '99887766', status: 'Pendiente', isDeleted: false },
  { id: '2', order_id_custom: 'JBS-00010', date: '2026-12-31T11:00:00', customerName: 'Luis Gómez', customerPhone: '88776655', status: 'Enviado', isDeleted: false },
  { id: '3', order_number: 11, date: '2026-12-20T09:00:00', customerName: 'Sofía Ruiz', customerPhone: '77665544', status: 'Completado', isDeleted: false },
  { id: '4', order_number: 12, date: '2026-12-21T09:00:00', customerName: 'Mario Paz', customerPhone: '66554433', status: 'Cancelado', isDeleted: false },
  { id: '5', order_number: 13, date: '2026-12-22T09:00:00', customerName: 'Eliminado', customerPhone: '55443322', status: 'Cancelado', isDeleted: true },
];

describe('Misión 07: orderHelpers (Paridad de cálculos, filtros y estados)', () => {
  it('1. getDisplayId respeta order_id_custom, order_number y fallback UUID', () => {
    assert.equal(getDisplayId({ order_id_custom: 'JBS-999' }), 'JBS-999');
    assert.equal(getDisplayId({ order_number: 7 }), 'JBS-00007');
    assert.equal(getDisplayId({ order_number: 'JBS-123' }), 'JBS-123');
    assert.equal(getDisplayId({ id: 'abcd-efgh' }), 'ABCD');
  });

  it('2. calculateOrderTotals conserva cálculos exactos con cupón, descuento admin y envío', () => {
    const items = [{ quantity: 2, price: 150, product: { sellingPrice: 200 } }];
    assert.equal(calculateTotalItems(items), 300);

    const res = calculateOrderTotals(
      items,
      'd1',
      deliveryMethods,
      { discountType: 'percentage', discountValue: 10 },
      20,
      'fixed'
    );
    assert.equal(res.subtotal, 300);
    assert.equal(res.discountAmount, 30);
    assert.equal(res.adminDiscountAmount, 20);
    assert.equal(res.total, 300); // 300 - 30 - 20 + 50
  });

  it('3. getFilteredOrders particiona tabs y aplica búsqueda y rango de fechas', () => {
    assert.equal(getFilteredOrders(sampleOrders, { activeTab: 'all' }).length, 4);
    assert.equal(getFilteredOrders(sampleOrders, { activeTab: 'active' }).length, 1);
    assert.equal(getFilteredOrders(sampleOrders, { activeTab: 'shipped' }).length, 1);
    assert.equal(getFilteredOrders(sampleOrders, { activeTab: 'completed' }).length, 1);
    assert.equal(getFilteredOrders(sampleOrders, { activeTab: 'cancelled' }).length, 1);
    assert.equal(getFilteredOrders(sampleOrders, { activeTab: 'deleted' }).length, 1);

    const bySearch = getFilteredOrders(sampleOrders, { activeTab: 'all', searchTerm: 'jbs-00010' });
    assert.equal(bySearch.length, 1);
    assert.equal(bySearch[0].id, '2');

    const byCustomDate = getFilteredOrders(sampleOrders, {
      activeTab: 'all',
      dateFilter: 'custom',
      customDateStart: '2026-12-30',
      customDateEnd: '2026-12-31',
    });
    assert.equal(byCustomDate.length, 2);
  });

  it('4. getAvailableOrderStatuses restringe transiciones desde Cancelado a Cancelado o Pendiente', () => {
    assert.deepEqual(getAvailableOrderStatuses('Cancelado', [{ name: 'Empacado' }]), ['Pendiente', 'Cancelado']);
    const normal = getAvailableOrderStatuses('Pendiente', [{ name: 'Empacado' }]);
    assert.ok(normal.includes('Empacado'));
    assert.ok(normal.includes('Enviado'));
  });

  it('5. buildWhatsAppOrderUrl normaliza 504 y retorna null sin teléfono', () => {
    assert.equal(buildWhatsAppOrderUrl({ customerPhone: '' }), null);
    const url = buildWhatsAppOrderUrl({ ...sampleOrders[0], items: [], total: 100 }, deliveryMethods);
    assert.ok(url.startsWith('https://wa.me/50499887766?text='));
  });
});
