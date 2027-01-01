import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

describe('Misión 03 - Auditoría de Acciones Administrativas', () => {
  it('1. Migración 14 define lista blanca sin PII y protege admin_audit_log contra escritura directa', () => {
    const sqlPath = path.resolve(process.cwd(), 'supabase/migrations/15_20261231_admin_audit_log.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');

    assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.admin_audit_log'));
    assert.ok(sql.includes('is_mfa_admin()'));
    assert.ok(sql.includes("auth.jwt() ->> 'aal') = 'aal2'"));
    assert.ok(sql.includes('jbs_audit_filter_fields'));
    assert.ok(sql.includes('trg_admin_audit_immutable'));
    assert.ok(sql.includes('REVOKE ALL ON public.admin_audit_log FROM PUBLIC, anon, authenticated'));
    assert.ok(sql.includes('GRANT SELECT ON public.admin_audit_log TO authenticated'));
    assert.ok(!sql.includes("'customerName'"));
    assert.ok(!sql.includes("'customerEmail'"));
    assert.ok(!sql.includes("'customerPhone'"));
    assert.ok(!sql.includes("'customerAddress'"));
  });

  it('2. db.js expone únicamente consulta paginada de solo lectura para auditoría administrativa', () => {
    const dbSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/services/db.js'), 'utf8');
    assert.ok(dbSrc.includes('export const adminAuditRepository'));
    assert.ok(dbSrc.includes("supabase.rpc('get_admin_audit_log_page'"));
    assert.ok(!dbSrc.includes("from('admin_audit_log').insert"));
    assert.ok(!dbSrc.includes("from('admin_audit_log').update"));
    assert.ok(!dbSrc.includes("from('admin_audit_log').delete"));
  });
});
