import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALERT_LEVELS,
  aggregateNetSalesFromKardex,
  evaluateProductReplenishment,
  buildReplenishmentReport,
} from '../inventoryReplenishment.js';
import { stockQuantity, validateInventoryRows } from '../inventoryInput.js';

describe('Misión 22 — Inventario avanzado, alertas, rotación y reposición explicable', () => {
  it('calcula demanda diaria, stock de seguridad y reposición explicable con datos completos (sin restar reservas dos veces)', () => {
    const product = { id: 'p1', sku: 'JBS-001', name: 'Sonajero QA', stock: 5, minStock: 4 };
    // 30 unidades vendidas en 30 días => 1.00 ud/día; lead=7 d (7), safety=3 d (3) => punto=10; stock neto=5 => sugerir 5
    const res = evaluateProductReplenishment(product, {
      netUnitsSold: 30,
      salesMovements: 10,
      historySpanDays: 25,
      periodDays: 30,
      leadTimeDays: 7,
      safetyDays: 3,
    });

    assert.equal(res.estimationStatus, 'COMPLETA');
    assert.equal(res.dailyDemand, 1);
    assert.equal(res.safetyStock, 3);
    assert.equal(res.reorderPoint, 10);
    assert.equal(res.suggestedQty, 5);
    assert.equal(res.daysOfCover, 5);
    assert.equal(res.alertLevel, ALERT_LEVELS.STOCKOUT_RISK);
    assert.match(res.explanation, /punto 10/);
    assert.match(res.explanation, /sugerir 5 uds/);
  });

  it('marca estimación como INCOMPLETA si falta historial o plazo de entrega explícito', () => {
    const product = { id: 'p2', sku: 'JBS-002', name: 'Producto Nuevo', stock: 2, minStock: 6 };
    const res = evaluateProductReplenishment(product, {
      netUnitsSold: 0,
      salesMovements: 0,
      historySpanDays: 3,
      periodDays: 30,
      leadTimeDays: null,
      safetyDays: 3,
    });

    assert.equal(res.estimationStatus, 'INCOMPLETA');
    assert.ok(res.incompleteReasons.length >= 2);
    assert.equal(res.alertLevel, ALERT_LEVELS.BELOW_MIN);
    assert.equal(res.suggestedQty, 4); // Referencia transparente por mínimo (6 - 2)
    assert.match(res.explanation, /Estimación incompleta/);
  });

  it('aggregateNetSalesFromKardex netea cancelaciones e ignora reservas de apartado para no duplicar demanda', () => {
    const now = new Date('2027-01-31T12:00:00Z');
    const from = new Date(now.getTime() - 30 * 86400000);
    const movements = [
      { product_id: 'p1', movement_type: 'VENTA', quantity_delta: -6, created_at: '2027-01-05T10:00:00Z' },
      { product_id: 'p1', movement_type: 'CANCELACION_PEDIDO', quantity_delta: 2, created_at: '2027-01-06T10:00:00Z' },
      { product_id: 'p1', movement_type: 'RESERVA_APARTADO', quantity_delta: -3, created_at: '2027-01-10T10:00:00Z' },
      { product_id: 'p1', movement_type: 'AJUSTE_MANUAL', quantity_delta: -1, created_at: '2027-01-12T10:00:00Z' },
    ];

    const map = aggregateNetSalesFromKardex(movements, { from, to: now });
    assert.equal(map.get('p1').netUnitsSold, 4); // 6 ventas - 2 cancelaciones; reserva y ajuste ignorados
  });

  it('buildReplenishmentReport ordena por severidad (AGOTADO -> BAJO_MINIMO -> OK) sin mutar stock', () => {
    const products = [
      { id: 'p-ok', sku: 'SKU-OK', name: 'Suficiente', stock: 50, minStock: 5 },
      { id: 'p-out', sku: 'SKU-OUT', name: 'Agotado', stock: 0, minStock: 5 },
      { id: 'p-low', sku: 'SKU-LOW', name: 'Bajo Mínimo', stock: 2, minStock: 5 },
    ];
    const report = buildReplenishmentReport(products, [], { periodDays: 30, leadTimeDays: 7, safetyDays: 3 });

    assert.equal(report.rows[0].sku, 'SKU-OUT');
    assert.equal(report.rows[0].alertLevel, ALERT_LEVELS.OUT_OF_STOCK);
    assert.equal(report.rows[1].sku, 'SKU-LOW');
    assert.equal(report.rows[1].alertLevel, ALERT_LEVELS.BELOW_MIN);
    assert.equal(report.summary.outOfStockCount, 1);
    assert.equal(report.summary.belowMinCount, 1);
    // Verifica que el arreglo original no fue mutado
    assert.equal(products[1].stock, 0);
  });

  it('rechaza stock negativo, SKU duplicado y Excel con stock_revision obsoleta', () => {
    assert.throws(() => stockQuantity(-1), /entero entre 0/);
    assert.throws(() => stockQuantity('3.5'), /entero entre 0/);

    const existing = [{ sku: 'SKU-1', stock: 5, stock_revision: 2 }];
    assert.throws(
      () => validateInventoryRows([{ SKU: 'SKU-1', Stock: 5, 'Versión stock': 2 }, { SKU: 'SKU-1', Stock: 6, 'Versión stock': 2 }], existing),
      /SKU duplicado/
    );
    assert.throws(
      () => validateInventoryRows([{ SKU: 'SKU-1', Stock: 5, 'Versión stock': 0 }], existing),
      /desactualizada/
    );
  });
});
