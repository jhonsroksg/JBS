import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  canViewFinancialProfitability,
  getTegucigalpaPeriodBounds,
  filterOrdersInRange,
  computeSalesProfitabilityMetrics,
  computeTopProducts,
} from '../salesProfitability.js';
import { resolveOrderFinancials, parseTegucigalpaBoundary } from '../reportExporters.js';

describe('Misión 21 — Ventas y Rentabilidad (HNL, America/Tegucigalpa y permisos)', () => {
  const baseFixtures = [
    // 1. Venta normal completada (2 uds x L 150 = L 300, envío L 50, total L 350, costo histórico L 90/u = L 180)
    {
      id: 'ord-normal',
      date: '2027-01-10T05:30:00.000Z', // 2027-01-09 23:30 America/Tegucigalpa (cruce de medianoche UTC)
      status: 'Completado',
      isDeleted: false,
      subtotal: 300,
      discountAmount: 0,
      deliveryCost: 50,
      total: 350,
      items: [{ productId: 'p1', name: 'Sonajero', quantity: 2, price: 150 }],
    },
    // 2. Oferta con cupón 10% (2 uds x L 200 = L 400, desc L 40, envío L 50, total L 410, estado Enviado = Cobrado)
    {
      id: 'ord-offer',
      date: '2027-01-10T18:00:00.000Z', // 2027-01-10 12:00 America/Tegucigalpa
      status: 'Enviado',
      isDeleted: false,
      subtotal: 400,
      discountAmount: 40,
      deliveryCost: 50,
      total: 410,
      items: [{ productId: 'p2', name: 'Mordedor Oferta', quantity: 2, price: 200 }],
    },
    // 3. Devolución parcial (subtotal L 250, sin desc, envío L 0, total L 250, devolución parcial L 50, Completado)
    {
      id: 'ord-partial-return',
      date: '2027-01-11T15:00:00.000Z',
      status: 'Completado',
      isDeleted: false,
      subtotal: 250,
      discountAmount: 0,
      deliveryCost: 0,
      total: 250,
      returned_amount: 50,
      items: [{ productId: 'p3', name: 'Cobija', quantity: 1, price: 250 }],
    },
    // 4. Pedido de apartado (Pendiente, sin duplicar con reserva de layaways: subtotal L 180, envío L 0, total L 180)
    {
      id: 'ord-layaway-gift',
      date: '2027-01-11T16:00:00.000Z',
      status: 'Pendiente',
      isDeleted: false,
      is_layaway_order: true,
      subtotal: 180,
      discountAmount: 0,
      deliveryCost: 0,
      total: 180,
      items: [{ productId: 'p4', name: 'Peluche Regalo', quantity: 1, price: 180 }],
    },
    // 5. Pedido cancelado (DEBE quedar excluido de ventas netas, facturado, cobrado, pendiente y top productos)
    {
      id: 'ord-cancelled',
      date: '2027-01-11T17:00:00.000Z',
      status: 'Cancelado',
      isDeleted: false,
      subtotal: 900,
      discountAmount: 0,
      deliveryCost: 50,
      total: 950,
      items: [{ productId: 'p5', name: 'Cuna Cancelada', quantity: 1, price: 900 }],
    },
  ];

  const fullHistoricalCosts = [
    { order_id: 'ord-normal', product_id: 'p1', unit_cost: 90 },         // 180
    { order_id: 'ord-offer', product_id: 'p2', unit_cost: 110 },         // 220
    { order_id: 'ord-partial-return', product_id: 'p3', unit_cost: 100 },// 100
    { order_id: 'ord-layaway-gift', product_id: 'p4', unit_cost: 80 },   // 80
  ];

  it('calcula manualmente ventas brutas, descuentos, devoluciones, ventas netas, facturado/cobrado/pendiente y margen con 100% cobertura', () => {
    const m = computeSalesProfitabilityMetrics(baseFixtures, {
      historicalCostRows: fullHistoricalCosts,
      includeCostMetrics: true,
    });

    // Activos: ord-normal (300), ord-offer (400), ord-partial-return (250), ord-layaway-gift (180) => 1130
    assert.equal(m.grossSales, 1130);
    assert.equal(m.discounts, 40);
    assert.equal(m.returns, 50);
    // Net sales = 1130 - 40 - 50 = 1040
    assert.equal(m.netSales, 1040);
    assert.equal(m.shippingTotal, 100);
    // Facturado neto con envío = 350 + 410 + (250 - 50) + 180 = 1140
    assert.equal(m.billedTotal, 1140);
    // Cobrado (Completado + Enviado) = 350 + 410 + 200 = 960
    assert.equal(m.collectedTotal, 960);
    // Pendiente = 180
    assert.equal(m.pendingTotal, 180);
    assert.equal(m.collectedTotal + m.pendingTotal, m.billedTotal);
    // Cancelado separado, nunca sumado
    assert.equal(m.cancelledCount, 1);
    assert.equal(m.cancelledAmount, 950);
    // Ticket promedio = 1140 / 4 = 285
    assert.equal(m.activeOrdersCount, 4);
    assert.equal(m.avgTicket, 285);
    // Apartado contabilizado una sola vez
    assert.equal(m.layawayOrdersCount, 1);
    assert.equal(m.layawayOrdersTotal, 180);
    // Costo histórico = 180 + 220 + 100 + 80 = 580; Utilidad bruta = 1040 - 580 = 460; Margen = 460 / 1040 * 100 = 44.23%
    assert.equal(m.costCoveragePct, 100);
    assert.equal(m.isMarginAvailable, true);
    assert.equal(m.historicalCost, 580);
    assert.equal(m.grossProfit, 460);
    assert.equal(m.grossMarginPct, 44.23);
  });

  it('marca margen como no disponible si falta costo histórico (sin reconstruir con costos actuales)', () => {
    const partialCosts = fullHistoricalCosts.slice(0, 3); // falta p4
    const m = computeSalesProfitabilityMetrics(baseFixtures, {
      historicalCostRows: partialCosts,
      includeCostMetrics: true,
    });

    assert.equal(m.costCoveredLines, 3);
    assert.equal(m.totalLines, 4);
    assert.equal(m.costCoveragePct, 75);
    assert.equal(m.isMarginAvailable, false);
    assert.equal(m.grossProfit, null);
    assert.equal(m.grossMarginPct, null);
  });

  it('maneja denominador cero y períodos vacíos sin NaN ni Infinity', () => {
    const m = computeSalesProfitabilityMetrics([], { includeCostMetrics: true });
    assert.equal(m.grossSales, 0);
    assert.equal(m.netSales, 0);
    assert.equal(m.avgTicket, 0);
    assert.equal(m.costCoveragePct, 0);
    assert.equal(m.isMarginAvailable, false);
    assert.equal(m.grossProfit, null);
    assert.equal(m.grossMarginPct, null);
  });

  it('respeta cortes de medianoche en America/Tegucigalpa y concilia con reportExporters', () => {
    // 2027-01-10T05:30:00.000Z corresponde al 2027-01-09 23:30 en Tegucigalpa (-06:00)
    const fromJan10 = parseTegucigalpaBoundary('2027-01-10', 'start');
    const toJan11 = parseTegucigalpaBoundary('2027-01-11', 'end');
    const inRange = filterOrdersInRange(baseFixtures, fromJan10, toJan11);

    assert.equal(inRange.some((o) => o.id === 'ord-normal'), false);
    assert.equal(inRange.some((o) => o.id === 'ord-offer'), true);

    const bounds = getTegucigalpaPeriodBounds('month', { now: new Date('2027-01-15T12:00:00Z') });
    assert.equal(bounds.startIso, '2027-01-01');
    assert.equal(bounds.endIso, '2027-01-15');

    // Conciliación con resolveOrderFinancials (PDF/Excel)
    const activeOrders = baseFixtures.filter((o) => !o.isDeleted && o.status !== 'Cancelado');
    const pdfExcelSubtotal = activeOrders.reduce((acc, o) => acc + resolveOrderFinancials(o).subtotal, 0);
    const dashboardMetrics = computeSalesProfitabilityMetrics(baseFixtures, { includeCostMetrics: false });
    assert.equal(dashboardMetrics.grossSales, pdfExcelSubtotal);

    // Top productos excluye cancelados
    const top = computeTopProducts(baseFixtures, 5);
    assert.equal(top.some((p) => p.name === 'Cuna Cancelada'), false);
  });

  it('restringe métricas financieras privadas a admin con MFA AAL2 y verifica migración 19 + rollback 19', () => {
    assert.equal(canViewFinancialProfitability({ role: 'admin', mfaLevel: 'aal2', hasMfaEnrolled: true }), true);
    assert.equal(canViewFinancialProfitability({ role: 'admin', mfaLevel: 'aal1', hasMfaEnrolled: true }), false);
    assert.equal(canViewFinancialProfitability({ role: 'vendedor', mfaLevel: 'aal2', hasMfaEnrolled: true }), false);
    assert.equal(canViewFinancialProfitability({ role: 'empleado', mfaLevel: 'aal1', hasMfaEnrolled: false }), false);
    assert.equal(canViewFinancialProfitability({ role: null }), false);

    // Si includeCostMetrics=false (perfil sin permiso), no devuelve campos de costo ni margen
    const restricted = computeSalesProfitabilityMetrics(baseFixtures, { includeCostMetrics: false });
    assert.equal('historicalCost' in restricted, false);
    assert.equal('grossProfit' in restricted, false);
    assert.equal('grossMarginPct' in restricted, false);

    const testDir = path.dirname(fileURLToPath(import.meta.url));
    const root = path.resolve(testDir, '../../..');
    const mig19 = fs.readFileSync(path.join(root, 'supabase/migrations/19_20270101_sales_profitability_and_historical_cost.sql'), 'utf8');
    const rb19 = fs.readFileSync(path.join(root, 'supabase/rollbacks/19_20270101_sales_profitability_and_historical_cost.rollback.sql'), 'utf8');

    assert.match(mig19, /CREATE TABLE IF NOT EXISTS public\.order_item_costs/);
    assert.match(mig19, /IF NOT public\.is_admin\(auth\.uid\(\)\) THEN/);
    assert.match(mig19, /REVOKE ALL ON TABLE public\.order_item_costs FROM anon/);
    assert.match(rb19, /DROP TRIGGER IF EXISTS trg_capture_order_item_costs/);
  });
});

it('una devolución total con envío no descuenta el envío de otra venta', () => {
  const result = computeSalesProfitabilityMetrics([
    {id:'a', status:'Devuelto', subtotal:100, deliveryCost:50, total:150, items:[]},
    {id:'b', status:'Completado', subtotal:200, deliveryCost:0, total:200, items:[]},
  ]);
  assert.equal(result.netSales, 200);
  assert.equal(result.billedTotal, 200);
  assert.equal(result.returns, 150);
});
