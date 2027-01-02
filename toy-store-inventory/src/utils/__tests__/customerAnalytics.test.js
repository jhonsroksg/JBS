import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LOYALTY_BENEFITS_ENABLED,
  CUSTOMER_SEGMENTS,
  buildCustomerDirectoryAnalytics,
  simulateLoyaltyProgram,
} from '../customerAnalytics.js';

describe('Misión 23 — Clientes, segmentación interna, aislamiento de invitados y fidelización inactiva', () => {
  const now = new Date('2027-01-20T18:00:00.000Z');

  const customers = [
    { id: 'cust-a', name: 'Cliente A Sintético', email: 'cliente-a@example.test', phone: '99990001' },
    { id: 'cust-b', name: 'Cliente B Sintético', email: 'cliente-b@example.test', phone: '99990002' },
  ];

  const orders = [
    // Cliente A: 3 compras confirmadas (900 + 800 + 500 - 100 devolución = 2100 HNL) => VIP
    { id: 'o1', customer_id: 'cust-a', status: 'Completado', isDeleted: false, date: '2027-01-05T15:00:00Z', total: 900 },
    { id: 'o2', customer_id: 'cust-a', status: 'Enviado', isDeleted: false, date: '2027-01-10T15:00:00Z', total: 800 },
    { id: 'o3', customer_id: 'cust-a', status: 'Completado', isDeleted: false, date: '2027-01-15T15:00:00Z', total: 500, returned_amount: 100 },
    // Cliente A: cancelado y apartado pendiente -> NO deben sumar a gasto confirmado ni frecuencia
    { id: 'o4', customer_id: 'cust-a', status: 'Cancelado', isDeleted: false, date: '2027-01-16T15:00:00Z', total: 1500 },
    { id: 'o5', customer_id: 'cust-a', status: 'Pendiente', is_layaway_order: true, isDeleted: false, date: '2027-01-17T15:00:00Z', total: 600 },
    // Cliente B: 1 compra confirmada hace más de 90 días => INACTIVO
    { id: 'o6', customer_id: 'cust-b', status: 'Completado', isDeleted: false, date: '2026-09-01T15:00:00Z', total: 350 },
    // Pedido de INVITADO con el MISMO correo y teléfono que Cliente B -> NO debe fusionarse automáticamente
    { id: 'o7', customer_id: null, customerEmail: 'cliente-b@example.test', customerPhone: '99990002', status: 'Completado', isDeleted: false, date: '2027-01-18T15:00:00Z', total: 700 },
  ];

  it('calcula gasto confirmado, frecuencia, devoluciones y segmentos reproducibles excluyendo cancelados y apartados pendientes', () => {
    const res = buildCustomerDirectoryAnalytics(customers, orders, { now });
    const custA = res.customers.find((c) => c.id === 'cust-a');
    const custB = res.customers.find((c) => c.id === 'cust-b');

    assert.equal(custA.confirmedOrdersCount, 3);
    assert.equal(custA.confirmedSpend, 2100);
    assert.equal(custA.returnedTotal, 100);
    assert.equal(custA.cancelledOrdersCount, 1);
    assert.equal(custA.pendingLayawayCount, 1);
    assert.equal(custA.segment, CUSTOMER_SEGMENTS.VIP);

    // Cliente B solo tiene 1 compra confirmada (antigua > 90 días) -> INACTIVO; el pedido invitado NO se fusiona
    assert.equal(custB.confirmedOrdersCount, 1);
    assert.equal(custB.confirmedSpend, 350);
    assert.equal(custB.segment, CUSTOMER_SEGMENTS.INACTIVE);

    // Invitados permanecen separados
    assert.equal(res.guestSummary.totalGuestOrders, 1);
    assert.equal(res.guestSummary.confirmedGuestOrders, 1);
    assert.equal(res.guestSummary.confirmedGuestSpend, 700);
  });

  it('simulador de fidelización mantiene beneficios desactivados, 0 descuento real y exige consentimiento explícito', () => {
    assert.equal(LOYALTY_BENEFITS_ENABLED, false);
    const sim = simulateLoyaltyProgram({ confirmedOrdersCount: 3, confirmedSpend: 2100 });
    assert.equal(sim.enabled, false);
    assert.equal(sim.rewardApplied, false);
    assert.equal(sim.discountGrantedHnl, 0);
    assert.equal(sim.consentConfirmed, false);
    assert.equal(sim.canEnrollWithoutConsent, false);
    assert.equal(sim.simulatedPoints, 105);
    assert.equal(sim.simulatedTier, 'ORO_SIMULADO');
  });

  it('Migración 20 y Rollback 20 endurecen public.customers con mínimo acceso (REVOKE anon + admin AAL2)', () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url));
    const root = path.resolve(testDir, '../../..');
    const mig20 = fs.readFileSync(path.join(root, 'supabase/migrations/20_20270101_customers_rls_hardening.sql'), 'utf8');
    const rb20 = fs.readFileSync(path.join(root, 'supabase/rollbacks/20_20270101_customers_rls_hardening.rollback.sql'), 'utf8');

    assert.match(mig20, /REVOKE ALL ON public\.customers FROM PUBLIC, anon, authenticated/);
    assert.match(mig20, /staff\.role = 'admin' AND \(SELECT auth\.jwt\(\) ->> 'aal'\) = 'aal2'/);
    assert.match(rb20, /DROP POLICY IF EXISTS jbs_customers_staff ON public\.customers/);
  });
});
