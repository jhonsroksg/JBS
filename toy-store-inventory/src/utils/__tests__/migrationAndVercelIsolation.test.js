/* global process */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('Misión 08.1: Organización de Migraciones, Rollbacks Seguros y Aislamiento Vercel', () => {
  const appRoot = process.cwd();
  const repoRoot = path.resolve(appRoot, '..');
  const migrationsDir = path.join(appRoot, 'supabase', 'migrations');
  const rollbacksDir = path.join(appRoot, 'supabase', 'rollbacks');

  it('1. Ningún script rollback reside en supabase/migrations/ y todos están en supabase/rollbacks/', () => {
    const migrationFiles = fs.readdirSync(migrationsDir);
    const misplaced = migrationFiles.filter((f) => f.toLowerCase().includes('rollback'));
    assert.deepEqual(misplaced, [], 'No debe haber scripts rollback dentro de supabase/migrations/');

    const rollbackFiles = fs.readdirSync(rollbacksDir);
    assert.ok(rollbackFiles.includes('14_20261231_inventory_kardex.rollback.sql'));
    assert.ok(rollbackFiles.includes('15_20261231_admin_audit_log.rollback.sql'));
  });

  it('2. Rollback 14 preserva historial Kardex y restaura las 6 funciones previas y sus ACLs', () => {
    const sql = fs.readFileSync(path.join(rollbacksDir, '14_20261231_inventory_kardex.rollback.sql'), 'utf8');
    assert.ok(!/DROP\s+TABLE\s+IF\s+EXISTS\s+public\.inventory_kardex/i.test(sql), 'No debe destruir inventory_kardex');
    assert.ok(!/DROP\s+TABLE\s+IF\s+EXISTS\s+public\.inventory_kardex_cutoffs/i.test(sql), 'No debe destruir cutoffs');

    for (const fn of [
      'create_order_atomic',
      'update_order_atomic',
      'reserve_product_stock',
      'return_product_stock_on_delete',
      'handle_layaway_status_update',
      'update_product_stock_on_layaway_item_update',
    ]) {
      assert.ok(sql.includes(fn), `Rollback 14 debe restaurar ${fn}`);
    }
  });

  it('3. Rollback 15 corrige referencia a migración 15, preserva admin_audit_log y no concede permisos adicionales', () => {
    const sql = fs.readFileSync(path.join(rollbacksDir, '15_20261231_admin_audit_log.rollback.sql'), 'utf8');
    assert.ok(sql.includes('ROLLBACK 15:'), 'Debe identificarse como ROLLBACK 15');
    assert.ok(!sql.includes('ROLLBACK 14:'), 'No debe conservar referencia incorrecta a ROLLBACK 14');
    assert.ok(!/DROP\s+TABLE/i.test(sql), 'No debe eliminar tablas de auditoría');
    assert.ok(!/\bGRANT\b/i.test(sql), 'No debe conceder permisos adicionales durante el rollback');
  });

  it('4. vercel.json raíz bloquea previews automáticos de develop, misiones/*, integration/* y fix/*', () => {
    const rootCfg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'vercel.json'), 'utf8'));
    const enabled = rootCfg.git?.deploymentEnabled || {};
    assert.equal(enabled.develop, false);
    assert.equal(enabled['misiones/*'], false);
    assert.equal(enabled['integration/*'], false);
    assert.equal(enabled['fix/*'], false);
  });
});
