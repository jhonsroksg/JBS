import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  assertLocalUrl,
  assertAllowedProject,
  assertSafeDirectory,
  resolveExternalKey
} from '../lib/guards.mjs';
import { encryptFile, decryptFile, sha256File } from '../lib/crypto.mjs';
import {
  DEFAULT_SCHEDULE_CONFIG,
  assertScheduleAllowed,
  acquireLock,
  simulateRetentionRotation
} from '../schedule.mjs';

describe('Misión 01 - Guardias, Cifrado y Programación de Respaldos', () => {
  it('1. Rechaza destinos no locales (URLs remotas o públicas)', () => {
    assert.doesNotThrow(() => assertLocalUrl('postgresql://postgres:postgres@127.0.0.1:57322/postgres', '--db-url'));
    assert.doesNotThrow(() => assertLocalUrl('http://localhost:57321', '--storage-url'));
    assert.throws(
      () => assertLocalUrl('https://yzzxqwqmxpmqododtsie.supabase.co', '--storage-url'),
      /Destino no local rechazado/
    );
    assert.throws(
      () => assertLocalUrl('postgresql://postgres:x@db.example.com:5432/postgres', '--db-url'),
      /Destino no local rechazado/
    );
  });

  it('2. Rechaza proyectos distintos de la lista blanca local permitida', () => {
    assert.equal(assertAllowedProject('jbs-qa-1231'), 'jbs-qa-1231');
    assert.throws(
      () => assertAllowedProject('yzzxqwqmxpmqododtsie'),
      /Proyecto no permitido/
    );
    assert.throws(
      () => assertAllowedProject('produccion-jbs'),
      /Proyecto no permitido/
    );
  });

  it('3. Rechaza carpetas inseguras (dentro de Git, raíz, /tmp directo, permisos abiertos)', () => {
    assert.throws(() => assertSafeDirectory('/'), /Carpeta insegura/);
    assert.throws(() => assertSafeDirectory('/tmp'), /Carpeta insegura/);
    assert.throws(() => assertSafeDirectory(process.cwd()), /dentro de un repositorio Git/);

    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'jbs-guard-test-'));
    try {
      const openDir = path.join(tmpBase, 'open');
      fs.mkdirSync(openDir, { mode: 0o755 });
      fs.chmodSync(openDir, 0o755);
      assert.throws(() => assertSafeDirectory(openDir), /permisos demasiado abiertos/);

      const secureDir = path.join(tmpBase, 'secure');
      const resolved = assertSafeDirectory(secureDir, { createIfMissing: true });
      assert.equal(fs.statSync(resolved).mode & 0o077, 0);
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it('4. Valida clave externa y rechaza claves dentro de Git o con permisos abiertos', () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'jbs-key-test-'));
    try {
      const keyPath = path.join(tmpBase, 'qa.key');
      fs.writeFileSync(keyPath, 'clave-qa-super-segura-123456\n', { mode: 0o644 });
      fs.chmodSync(keyPath, 0o644);
      assert.throws(() => resolveExternalKey({ keyFile: keyPath }), /Permisos inseguros/);

      fs.chmodSync(keyPath, 0o600);
      assert.equal(resolveExternalKey({ keyFile: keyPath }), 'clave-qa-super-segura-123456');
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it('5. Cifra y descifra con OpenSSL AES-256-CBC PBKDF2 y falla con clave incorrecta', async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'jbs-crypto-test-'));
    try {
      const plain = path.join(tmpBase, 'plain.txt');
      const enc = path.join(tmpBase, 'plain.txt.enc');
      const dec = path.join(tmpBase, 'dec.txt');
      fs.writeFileSync(plain, 'contenido-de-prueba-jbs-qa');

      const key = 'qa-test-key-2026-abcdef';
      encryptFile(plain, enc, key);
      assert.notEqual(fs.readFileSync(enc, 'utf8'), 'contenido-de-prueba-jbs-qa');

      assert.throws(() => decryptFile(enc, dec, 'clave-incorrecta-123456'), /clave incorrecta/);

      decryptFile(enc, dec, key);
      assert.equal(await sha256File(plain), await sha256File(dec));
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it('6. Programación desactivada por defecto fuera de QA y lockfile evita solapamientos', () => {
    assert.equal(DEFAULT_SCHEDULE_CONFIG.enabled, false);
    assert.equal(DEFAULT_SCHEDULE_CONFIG.cron, '0 2 * * *');
    assert.equal(DEFAULT_SCHEDULE_CONFIG.timezone, 'America/Tegucigalpa');
    assert.deepEqual(DEFAULT_SCHEDULE_CONFIG.retention, { daily: 7, weekly: 4 });

    assert.throws(() => assertScheduleAllowed({}), /deshabilitada fuera de QA/);
    assert.throws(() => assertScheduleAllowed({ JBS_ENV: 'production', JBS_BACKUP_SCHEDULE_ENABLED: 'true' }), /deshabilitada fuera de QA/);
    assert.throws(() => assertScheduleAllowed({ JBS_ENV: 'qa' }), /deshabilitada por defecto/);
    assert.doesNotThrow(() => assertScheduleAllowed({ JBS_ENV: 'qa', JBS_BACKUP_SCHEDULE_ENABLED: 'true' }));

    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'jbs-lock-test-'));
    try {
      const lockPath = path.join(tmpBase, '.backup.lock');
      const release = acquireLock(lockPath);
      assert.throws(() => acquireLock(lockPath), /Ejecución simultánea bloqueada/);
      release();
      const release2 = acquireLock(lockPath);
      release2();
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it('7. Simula rotación 7 diarios + 4 semanales sin eliminar archivos', () => {
    const entries = [];
    const baseTime = new Date('2026-12-31T08:00:00Z').getTime(); // 02:00 America/Tegucigalpa
    for (let i = 0; i < 45; i++) {
      entries.push({
        archive: `backup-day-${i}.tar.gz.enc`,
        timestamp: new Date(baseTime - i * 86400000).toISOString()
      });
    }
    const sim = simulateRetentionRotation(entries, { daily: 7, weekly: 4 });
    assert.equal(sim.keepDaily.length, 7);
    assert.equal(sim.keepWeekly.length, 4);
    assert.equal(sim.wouldExpire.length, 45 - 11);
    assert.equal(sim.deletedCount, 0);
  });
});
