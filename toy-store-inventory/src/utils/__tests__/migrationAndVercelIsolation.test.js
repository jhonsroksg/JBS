/* global process */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const REQUIRED_FUNCTION_SIGNATURES = [
  { name: 'create_order_atomic', paramsPattern: '[^)]*jsonb' },
  { name: 'update_order_atomic', paramsPattern: '[^)]*uuid\\s*,\\s*[^)]*integer\\s*,\\s*[^)]*jsonb' },
  { name: 'reserve_product_stock', paramsPattern: '\\s*' },
  { name: 'return_product_stock_on_delete', paramsPattern: '\\s*' },
  { name: 'handle_layaway_status_update', paramsPattern: '\\s*' },
  { name: 'update_product_stock_on_layaway_item_update', paramsPattern: '\\s*' },
];

/**
 * Valida estructuralmente el rollback de Kardex:
 * - No destruye tablas históricas.
 * - Contiene CREATE OR REPLACE FUNCTION completo (firma + cuerpo) para las 6 funciones.
 * - No contiene referencias operativas a Kardex dentro de las 6 definiciones restauradas.
 */
function validateKardexRollbackSql(sql) {
  assert.ok(!/DROP\s+TABLE\s+IF\s+EXISTS\s+public\.inventory_kardex/i.test(sql), 'No debe destruir inventory_kardex');
  assert.ok(!/DROP\s+TABLE\s+IF\s+EXISTS\s+public\.inventory_kardex_cutoffs/i.test(sql), 'No debe destruir cutoffs');

  const extractedBodies = [];
  for (const fn of REQUIRED_FUNCTION_SIGNATURES) {
    const fnRegex = new RegExp(
      `CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+public\\.${fn.name}\\(${fn.paramsPattern}\\)[\\s\\S]*?(?:\\$function\\$|\\$\\$)[\\s\\S]*?END;\\s*(?:\\$function\\$|\\$\\$)`,
      'i'
    );
    const match = sql.match(fnRegex);
    assert.ok(match, `Falta definición completa CREATE OR REPLACE FUNCTION para public.${fn.name}`);
    extractedBodies.push(match[0]);
  }

  const combinedBodies = extractedBodies.join('\n');
  for (const forbidden of ['inventory_kardex', 'jbs_kardex', 'adjust_product_stock_atomic']) {
    assert.ok(
      !combinedBodies.toLowerCase().includes(forbidden),
      `Las funciones restauradas no deben conservar dependencia operativa de Kardex (${forbidden})`
    );
  }
}

describe('Misión 08.2: Organización de Migraciones, Rollbacks Verificables y Aislamiento Vercel', () => {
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

  it('2. Rollback 14 contiene las 6 definiciones completas CREATE OR REPLACE FUNCTION sin dependencias de Kardex', () => {
    const sql = fs.readFileSync(path.join(rollbacksDir, '14_20261231_inventory_kardex.rollback.sql'), 'utf8');
    validateKardexRollbackSql(sql);
  });

  it('3. Prueba negativa: el rollback defectuoso de 08.1 (solo GRANTs sin definiciones) o sin una función DEBE fallar', () => {
    const defective081Like = `
      BEGIN;
      DROP TRIGGER IF EXISTS jbs_products_kardex_audit ON public.products;
      -- Restauración íntegra de las 6 funciones previas a la migración 14
      GRANT EXECUTE ON FUNCTION public.create_order_atomic(jsonb) TO anon, authenticated, service_role;
      GRANT EXECUTE ON FUNCTION public.update_order_atomic(uuid, integer, jsonb) TO authenticated, service_role;
      GRANT EXECUTE ON FUNCTION public.reserve_product_stock() TO anon, authenticated, service_role;
      GRANT EXECUTE ON FUNCTION public.return_product_stock_on_delete() TO anon, authenticated, service_role;
      GRANT EXECUTE ON FUNCTION public.handle_layaway_status_update() TO anon, authenticated, service_role;
      GRANT EXECUTE ON FUNCTION public.update_product_stock_on_layaway_item_update() TO anon, authenticated, service_role;
      COMMIT;
    `;
    assert.throws(
      () => validateKardexRollbackSql(defective081Like),
      /Falta definición completa CREATE OR REPLACE FUNCTION/,
      'El rollback sin definiciones debe ser rechazado aunque tenga todos los GRANT'
    );

    const fullSql = fs.readFileSync(path.join(rollbacksDir, '14_20261231_inventory_kardex.rollback.sql'), 'utf8');
    const missingOneFn = fullSql.replace(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.reserve_product_stock\(\)[\s\S]*?\$function\$\s*;/i,
      '-- eliminada intencionalmente para prueba negativa'
    );
    assert.throws(
      () => validateKardexRollbackSql(missingOneFn),
      /reserve_product_stock/,
      'Debe fallar si falta cualquiera de las 6 definiciones aunque permanezcan sus GRANT'
    );
  });

  it('4. Rollback 15 corrige referencia a migración 15, preserva admin_audit_log y no concede permisos adicionales', () => {
    const sql = fs.readFileSync(path.join(rollbacksDir, '15_20261231_admin_audit_log.rollback.sql'), 'utf8');
    assert.ok(sql.includes('ROLLBACK 15:'), 'Debe identificarse como ROLLBACK 15');
    assert.ok(!sql.includes('ROLLBACK 14:'), 'No debe conservar referencia incorrecta a ROLLBACK 14');
    assert.ok(!/DROP\s+TABLE/i.test(sql), 'No debe eliminar tablas de auditoría');
    assert.ok(!/\bGRANT\b/i.test(sql), 'No debe conceder permisos adicionales durante el rollback');
  });

  it('5. vercel.json raíz bloquea previews automáticos de develop, misiones/*, integration/* y fix/*', () => {
    const rootCfg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'vercel.json'), 'utf8'));
    const enabled = rootCfg.git?.deploymentEnabled || {};
    assert.equal(enabled.develop, false);
    assert.equal(enabled['misiones/*'], false);
    assert.equal(enabled['integration/*'], false);
    assert.equal(enabled['fix/*'], false);
  });
});
