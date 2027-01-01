#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import {
  assertLocalUrl,
  assertAllowedProject,
  assertSafeDirectory,
  resolveExternalKey,
  resolveServiceKey,
  isInsideGitRepo
} from './lib/guards.mjs';
import { decryptFile, sha256File } from './lib/crypto.mjs';
import { assertEmptyTargetDatabase, restoreDatabase, collectDatabaseSnapshot } from './lib/postgres.mjs';
import { restoreStorageBinaries, verifyStorageBinaries } from './lib/storage.mjs';

export async function runRestore({
  projectRef,
  dbUrl,
  storageUrl,
  archivePath,
  workDir = '/tmp/jbs-restore-work',
  keyFile = null,
  serviceKeyFile = null,
  allowedProjects = null
}) {
  const startedAt = Date.now();

  const cleanProject = assertAllowedProject(projectRef, allowedProjects);
  assertLocalUrl(dbUrl, '--db-url');
  assertLocalUrl(storageUrl, '--storage-url');

  if (!archivePath) {
    throw new Error('[GUARD] --archive es obligatorio.');
  }
  const resolvedArchive = path.resolve(archivePath);
  if (isInsideGitRepo(resolvedArchive)) {
    throw new Error('[GUARD] El archivo de respaldo no debe residir dentro del repositorio Git.');
  }
  if (!fs.existsSync(resolvedArchive)) {
    throw new Error(`[GUARD] No existe el archivo de respaldo: "${resolvedArchive}".`);
  }

  const safeWorkDir = assertSafeDirectory(workDir, { createIfMissing: true });
  const encryptionKey = resolveExternalKey({ keyFile });
  const serviceKey = resolveServiceKey({ serviceKeyFile });

  // Verificar sidecar .sha256 si existe junto al archivo cifrado
  const sidecarShaPath = resolvedArchive.replace(/\.tar\.gz\.enc$/, '.sha256');
  if (fs.existsSync(sidecarShaPath)) {
    const expectedLine = fs.readFileSync(sidecarShaPath, 'utf8').trim();
    const expectedSha = expectedLine.split(/\s+/)[0];
    const actualSha = await sha256File(resolvedArchive);
    if (expectedSha && actualSha !== expectedSha) {
      throw new Error(
        `[INTEGRITY] El archivo cifrado fue alterado (SHA-256 no coincide con ${path.basename(sidecarShaPath)}).`
      );
    }
  }

  const stagingDir = path.join(safeWorkDir, `.restore-staging-${Date.now()}-${process.pid}`);
  const tarPath = path.join(stagingDir, 'decrypted.tar.gz');
  const extractDir = path.join(stagingDir, 'extracted');

  fs.mkdirSync(extractDir, { recursive: true, mode: 0o700 });

  try {
    // 1. Descifrar y extraer en staging sin tocar el destino
    decryptFile(resolvedArchive, tarPath, encryptionKey);

    const tarRes = spawnSync('tar', ['-xzf', tarPath, '-C', extractDir], { encoding: 'utf8' });
    if (tarRes.status !== 0) {
      throw new Error(`[TAR] El respaldo descifrado está corrupto o incompleto: ${(tarRes.stderr || '').trim()}`);
    }

    // 2. Validar manifest completo y todos los SHA-256 internos ANTES de tocar la BD destino
    const manifestPath = path.join(extractDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      throw new Error('[INTEGRITY] Falta manifest.json dentro del respaldo.');
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest.status !== 'COMPLETE') {
      throw new Error(`[INTEGRITY] Respaldo inválido o parcial (status="${manifest.status}").`);
    }

    for (const [key, fileName] of Object.entries(manifest.database?.files || {})) {
      const filePath = path.join(extractDir, fileName);
      if (!fs.existsSync(filePath)) {
        throw new Error(`[INTEGRITY] Archivo SQL faltante en el respaldo: "${fileName}".`);
      }
      const expectedHash = manifest.database?.fileHashes?.[key];
      const actualHash = await sha256File(filePath);
      if (!expectedHash || actualHash !== expectedHash) {
        throw new Error(`[INTEGRITY] Hash SHA-256 inválido en "${fileName}". Restauración abortada.`);
      }
    }

    // Verificar hashes de archivos de Storage antes de tocar el destino
    for (const item of manifest.storage?.files || []) {
      const filePath = path.join(extractDir, item.relPath);
      if (!fs.existsSync(filePath)) {
        throw new Error(`[INTEGRITY] Archivo de Storage faltante en el respaldo: "${item.relPath}".`);
      }
      const actualHash = await sha256File(filePath);
      if (actualHash !== item.sha256) {
        throw new Error(`[INTEGRITY] Hash SHA-256 inválido en "${item.relPath}". Restauración abortada.`);
      }
    }

    // 3. Rechazar si la base de datos destino NO está vacía
    assertEmptyTargetDatabase(dbUrl);

    // 4. Restaurar base de datos y Storage
    restoreDatabase({ dbUrl, extractDir, manifest });
    const uploadedCount = await restoreStorageBinaries({
      storageUrl,
      serviceKey,
      extractDir,
      manifest
    });

    // 5. Contrastar estado post-restauración (conteos, secuencias, RLS y hashes en Storage)
    const postSnapshot = collectDatabaseSnapshot(dbUrl);
    const verifiedStorage = await verifyStorageBinaries({
      storageUrl,
      serviceKey,
      expectedFiles: manifest.storage?.files || []
    });

    return {
      status: 'RESTORED',
      targetProjectRef: cleanProject,
      sourceProjectRef: manifest.projectRef,
      restoredTables: postSnapshot.counts,
      restoredSequences: postSnapshot.sequences,
      rlsEnabled: postSnapshot.rlsEnabled,
      restoredStorageFiles: uploadedCount,
      verifiedStorageFiles: verifiedStorage.length,
      durationMs: Date.now() - startedAt
    };
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      'project-ref': { type: 'string' },
      'db-url': { type: 'string' },
      'storage-url': { type: 'string' },
      archive: { type: 'string' },
      'work-dir': { type: 'string' },
      'key-file': { type: 'string' },
      'service-key-file': { type: 'string' }
    }
  });

  const result = await runRestore({
    projectRef: values['project-ref'],
    dbUrl: values['db-url'],
    storageUrl: values['storage-url'],
    archivePath: values.archive,
    workDir: values['work-dir'] || '/tmp/jbs-restore-work',
    keyFile: values['key-file'] || null,
    serviceKeyFile: values['service-key-file'] || null
  });

  console.log(JSON.stringify(result, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
