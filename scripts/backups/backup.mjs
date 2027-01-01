#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import {
  assertLocalUrl,
  assertAllowedProject,
  assertSafeDirectory,
  resolveExternalKey,
  resolveServiceKey
} from './lib/guards.mjs';
import { encryptFile, sha256File } from './lib/crypto.mjs';
import { captureDatabase, collectDatabaseSnapshot } from './lib/postgres.mjs';
import { captureStorageBinaries } from './lib/storage.mjs';

export const BACKUP_EXCLUSIONS = [
  'Contraseñas y hashes de roles de PostgreSQL (--no-role-passwords)',
  'Sesiones activas y tokens efímeros (auth.sessions, auth.refresh_tokens, auth.mfa_amr_claims, auth.flow_state, auth.one_time_tokens)',
  'Registros de auditoría efímeros (auth.audit_log_entries)',
  'Secretos de instancia (JWT_SECRET, ANON_KEY, SERVICE_ROLE_KEY, pgsodium/Vault)',
  'Secretos de Edge Functions y servicios externos (RESEND_API_KEY, ORDER_WEBHOOK_SECRET)',
  'Código fuente y configuración de despliegue (Vercel env vars, DNS, certificados TLS, Edge Functions desplegadas)'
];

function getCodeVersion() {
  try {
    const gitSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const status = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
    return { gitSha, dirty: status.length > 0 };
  } catch {
    return { gitSha: 'unknown', dirty: true };
  }
}

function formatTegucigalpa(date) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/Tegucigalpa',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  })
    .format(date)
    .replace(' ', 'T') + '-06:00';
}

export async function runBackup({
  projectRef,
  dbUrl,
  storageUrl,
  outDir,
  keyFile = null,
  serviceKeyFile = null,
  allowedProjects = null,
  simulateMidCaptureChangeHook = null
}) {
  const startedAt = Date.now();
  const now = new Date();

  const cleanProject = assertAllowedProject(projectRef, allowedProjects);
  assertLocalUrl(dbUrl, '--db-url');
  assertLocalUrl(storageUrl, '--storage-url');
  const safeOutDir = assertSafeDirectory(outDir, { createIfMissing: true });
  const encryptionKey = resolveExternalKey({ keyFile });
  const serviceKey = resolveServiceKey({ serviceKeyFile });

  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const baseName = `jbs-backup-${cleanProject}-${stamp}`;
  const stagingDir = path.join(safeOutDir, `.staging-${stamp}-${process.pid}`);
  const tarPath = path.join(safeOutDir, `.tmp-${baseName}.tar.gz`);
  const tmpEncPath = path.join(safeOutDir, `.tmp-${baseName}.tar.gz.enc`);
  const finalEncPath = path.join(safeOutDir, `${baseName}.tar.gz.enc`);
  const finalShaPath = path.join(safeOutDir, `${baseName}.sha256`);
  const finalMetaPath = path.join(safeOutDir, `${baseName}.meta.json`);

  fs.mkdirSync(stagingDir, { recursive: true, mode: 0o700 });

  try {
    const dbResult = captureDatabase({ dbUrl, stagingDir });

    if (typeof simulateMidCaptureChangeHook === 'function') {
      await simulateMidCaptureChangeHook();
    }

    const storageFiles = await captureStorageBinaries({
      dbUrl,
      storageUrl,
      serviceKey,
      stagingDir
    });

    // Verificación final de consistencia de BD al cerrar captura (DB + Storage)
    const endDbSnapshot = collectDatabaseSnapshot(dbUrl);
    if (JSON.stringify(dbResult.snapshot) !== JSON.stringify(endDbSnapshot)) {
      throw new Error(
        '[CAPTURE] La base de datos cambió entre la captura SQL y la captura de Storage. Copia parcial abortada.'
      );
    }

    const dbFileHashes = {};
    for (const [k, fileName] of Object.entries(dbResult.files)) {
      dbFileHashes[k] = await sha256File(path.join(stagingDir, fileName));
    }

    const totalStorageBytes = storageFiles.reduce((acc, f) => acc + f.size, 0);
    const durationMs = Date.now() - startedAt;

    const manifest = {
      schemaVersion: 1,
      status: 'COMPLETE',
      projectRef: cleanProject,
      codeVersion: getCodeVersion(),
      timestamps: {
        utc: now.toISOString(),
        tegucigalpa: formatTegucigalpa(now)
      },
      database: {
        files: dbResult.files,
        fileHashes: dbFileHashes,
        counts: dbResult.snapshot.counts,
        sequences: dbResult.snapshot.sequences,
        rlsEnabled: dbResult.snapshot.rlsEnabled
      },
      storage: {
        totalFiles: storageFiles.length,
        totalBytes: totalStorageBytes,
        files: storageFiles
      },
      exclusions: BACKUP_EXCLUSIONS,
      durationMs
    };

    const manifestPath = path.join(stagingDir, 'manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });

    const tarRes = spawnSync('tar', ['-czf', tarPath, '-C', stagingDir, '.'], { encoding: 'utf8' });
    if (tarRes.status !== 0) {
      throw new Error(`[TAR] Error empaquetando respaldo: ${(tarRes.stderr || '').trim()}`);
    }

    encryptFile(tarPath, tmpEncPath, encryptionKey);
    const archiveSha256 = await sha256File(tmpEncPath);

    // Promoción atómica solo cuando todo finalizó con éxito
    fs.renameSync(tmpEncPath, finalEncPath);
    fs.writeFileSync(finalShaPath, `${archiveSha256}  ${path.basename(finalEncPath)}\n`, { mode: 0o600 });

    const metaSummary = {
      status: 'COMPLETE',
      projectRef: cleanProject,
      archive: path.basename(finalEncPath),
      sha256: archiveSha256,
      timestamps: manifest.timestamps,
      codeVersion: manifest.codeVersion,
      tableCounts: manifest.database.counts,
      storageFiles: manifest.storage.totalFiles,
      storageBytes: manifest.storage.totalBytes,
      durationMs: Date.now() - startedAt
    };
    fs.writeFileSync(finalMetaPath, JSON.stringify(metaSummary, null, 2), { mode: 0o600 });

    return {
      archivePath: finalEncPath,
      shaPath: finalShaPath,
      metaPath: finalMetaPath,
      manifest,
      metaSummary
    };
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    fs.rmSync(tarPath, { force: true });
    fs.rmSync(tmpEncPath, { force: true });
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      'project-ref': { type: 'string' },
      'db-url': { type: 'string' },
      'storage-url': { type: 'string' },
      'out-dir': { type: 'string' },
      'key-file': { type: 'string' },
      'service-key-file': { type: 'string' }
    }
  });

  const result = await runBackup({
    projectRef: values['project-ref'],
    dbUrl: values['db-url'],
    storageUrl: values['storage-url'],
    outDir: values['out-dir'],
    keyFile: values['key-file'] || null,
    serviceKeyFile: values['service-key-file'] || null
  });

  console.log(JSON.stringify(result.metaSummary, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
