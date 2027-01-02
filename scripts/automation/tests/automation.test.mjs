import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  executeAutomatedTask,
  pauseTask,
  resumeTask,
  readAutomationState,
  getTegucigalpaPeriodKey,
} from '../lib/runner.mjs';
import { buildDailySalesSummary, buildInventoryReplenishmentSummary } from '../tasks.mjs';

function makeTempStateDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jbs-m24-state-'));
}

describe('Misión 24 — Automatización administrativa idempotente y segura', () => {
  it('1. Dos ejecuciones simultáneas: solo una ejecuta y escribe, la segunda queda bloqueada por [LOCK]', async () => {
    const dir = makeTempStateDir();
    try {
      let releaseFirst;
      const blocker = new Promise((resolve) => { releaseFirst = resolve; });

      const firstPromise = executeAutomatedTask({
        taskName: 'daily-sales-summary',
        periodKey: '2027-01-10',
        stateDir: dir,
        mode: 'manual',
        handler: async () => {
          await blocker;
          return buildDailySalesSummary([], '2027-01-10');
        },
      });

      // Pequeña espera para asegurar que la primera adquirió el lock
      await new Promise((r) => setTimeout(r, 20));

      await assert.rejects(
        () =>
          executeAutomatedTask({
            taskName: 'daily-sales-summary',
            periodKey: '2027-01-10',
            stateDir: dir,
            mode: 'manual',
            handler: async () => buildDailySalesSummary([], '2027-01-10'),
          }),
        /\[LOCK\] Ejecución simultánea bloqueada/
      );

      releaseFirst();
      const firstResult = await firstPromise;
      assert.equal(firstResult.status, 'COMPLETED');

      // Re-ejecución posterior del mismo período es idempotente (1 solo resultado por período)
      const replay = await executeAutomatedTask({
        taskName: 'daily-sales-summary',
        periodKey: '2027-01-10',
        stateDir: dir,
        mode: 'manual',
        handler: async () => {
          throw new Error('No debe re-ejecutarse un período ya completado');
        },
      });
      assert.equal(replay.status, 'SKIPPED_ALREADY_COMPLETED');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('2. Fallo a mitad con reintentos limitados y recuperación posterior conservando lastSuccess', async () => {
    const dir = makeTempStateDir();
    try {
      // Primero un día previo exitoso
      const day1 = await executeAutomatedTask({
        taskName: 'daily-sales-summary',
        periodKey: '2027-01-09',
        stateDir: dir,
        mode: 'manual',
        handler: async () => buildDailySalesSummary([], '2027-01-09'),
      });
      assert.equal(day1.status, 'COMPLETED');

      // Día 2 falla todos los reintentos (maxRetries=2 => 3 intentos)
      let failAttempts = 0;
      const failed = await executeAutomatedTask({
        taskName: 'daily-sales-summary',
        periodKey: '2027-01-10',
        stateDir: dir,
        mode: 'manual',
        maxRetries: 2,
        handler: async () => {
          failAttempts += 1;
          throw new Error('Fallo transitorio simulado con correo cliente@example.test y Bearer tok_123');
        },
      });
      assert.equal(failed.status, 'FAILED');
      assert.equal(failAttempts, 3);
      // Redacción de PII/secretos en error y logs
      assert.equal(failed.error.includes('cliente@example.test'), false);
      assert.equal(failed.error.includes('tok_123'), false);

      const stateMid = readAutomationState(dir);
      assert.equal(stateMid.tasks['daily-sales-summary'].lastSuccess.periodKey, '2027-01-09');
      assert.equal(stateMid.tasks['daily-sales-summary'].completedPeriods['2027-01-10'], undefined);

      // Reintento tras corregir el fallo -> completa una sola vez
      const recovered = await executeAutomatedTask({
        taskName: 'daily-sales-summary',
        periodKey: '2027-01-10',
        stateDir: dir,
        mode: 'manual',
        handler: async () => buildDailySalesSummary([], '2027-01-10'),
      });
      assert.equal(recovered.status, 'COMPLETED');
      const stateAfter = readAutomationState(dir);
      assert.equal(stateAfter.tasks['daily-sales-summary'].lastSuccess.periodKey, '2027-01-10');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('3. Cambio de día en America/Tegucigalpa, período vacío y cuadre exacto de totales con fuente', async () => {
    const dir = makeTempStateDir();
    try {
      // 2027-01-10T05:30:00Z = 2027-01-09 23:30 en Tegucigalpa (-06:00)
      assert.equal(getTegucigalpaPeriodKey('2027-01-10T05:30:00.000Z'), '2027-01-09');
      // 2027-01-10T06:00:00Z = 2027-01-10 00:00 en Tegucigalpa (-06:00)
      assert.equal(getTegucigalpaPeriodKey('2027-01-10T06:00:00.000Z'), '2027-01-10');

      const orders = [
        { id: 'o1', date: '2027-01-10T05:30:00.000Z', status: 'Completado', subtotal: 300, discountAmount: 30, deliveryCost: 50, total: 320 },
        { id: 'o2', date: '2027-01-10T06:05:00.000Z', status: 'Pendiente', subtotal: 200, discountAmount: 0, deliveryCost: 50, total: 250 },
        { id: 'o3', date: '2027-01-10T18:00:00.000Z', status: 'Cancelado', subtotal: 500, discountAmount: 0, deliveryCost: 50, total: 550 },
      ];

      const rJan09 = await executeAutomatedTask({
        taskName: 'daily-sales-summary',
        periodKey: '2027-01-09',
        stateDir: dir,
        mode: 'manual',
        handler: async ({ periodKey }) => buildDailySalesSummary(orders, periodKey),
      });
      const rJan10 = await executeAutomatedTask({
        taskName: 'daily-sales-summary',
        periodKey: '2027-01-10',
        stateDir: dir,
        mode: 'manual',
        handler: async ({ periodKey }) => buildDailySalesSummary(orders, periodKey),
      });
      const rEmpty = await executeAutomatedTask({
        taskName: 'daily-sales-summary',
        periodKey: '2027-01-11',
        stateDir: dir,
        mode: 'manual',
        handler: async ({ periodKey }) => buildDailySalesSummary(orders, periodKey),
      });

      assert.equal(rJan09.result.periodKey, '2027-01-09');
      assert.equal(rJan09.result.activeOrdersCount, 1);
      assert.equal(rJan09.result.netSalesHnl, 270);
      assert.equal(rJan09.result.collectedTotalHnl, 320);

      assert.equal(rJan10.result.activeOrdersCount, 1);
      assert.equal(rJan10.result.cancelledCount, 1);
      assert.equal(rJan10.result.pendingTotalHnl, 250);
      assert.equal(rJan10.result.collectedTotalHnl, 0);

      assert.equal(rEmpty.result.activeOrdersCount, 0);
      assert.equal(rEmpty.result.billedTotalHnl, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('4. Modo dry-run, pausa/reanudación e informe de reposición de solo lectura', async () => {
    const dir = makeTempStateDir();
    try {
      const products = [
        { id: 'p1', sku: 'SKU-A', stock: 0, minStock: 4 },
        { id: 'p2', sku: 'SKU-B', stock: 3, minStock: 5 },
      ];
      const kardex = [
        { product_id: 'p2', movement_type: 'VENTA', quantity_delta: -15, created_at: '2027-01-05T12:00:00Z' },
      ];

      // Dry-run NO guarda en completedPeriods
      const dry = await executeAutomatedTask({
        taskName: 'inventory-replenishment-report',
        periodKey: '2027-01-10',
        stateDir: dir,
        mode: 'dry-run',
        handler: async ({ periodKey }) => buildInventoryReplenishmentSummary(products, kardex, { periodKey }),
      });
      assert.equal(dry.status, 'DRY_RUN_OK');
      assert.equal(dry.result.outOfStockCount, 1);
      assert.equal(dry.result.belowMinCount, 1);
      assert.equal(readAutomationState(dir).tasks['inventory-replenishment-report'], undefined);

      // Pausa bloquea ejecución
      pauseTask(dir, 'inventory-replenishment-report', 'Mantenimiento QA');
      const paused = await executeAutomatedTask({
        taskName: 'inventory-replenishment-report',
        periodKey: '2027-01-10',
        stateDir: dir,
        mode: 'manual',
        handler: async ({ periodKey }) => buildInventoryReplenishmentSummary(products, kardex, { periodKey }),
      });
      assert.equal(paused.status, 'PAUSED');

      // Reanudación permite completar
      resumeTask(dir, 'inventory-replenishment-report');
      const done = await executeAutomatedTask({
        taskName: 'inventory-replenishment-report',
        periodKey: '2027-01-10',
        stateDir: dir,
        mode: 'manual',
        handler: async ({ periodKey }) => buildInventoryReplenishmentSummary(products, kardex, { periodKey }),
      });
      assert.equal(done.status, 'COMPLETED');
      // Stock original no fue mutado
      assert.equal(products[0].stock, 0);
      assert.equal(products[1].stock, 3);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
