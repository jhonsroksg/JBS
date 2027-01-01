import fs from 'node:fs';
import path from 'node:path';
import { sha256File } from './crypto.mjs';
import { runPsql } from './postgres.mjs';

function encodeStoragePath(objectName) {
  return objectName
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/**
 * Lista todos los objetos registrados en storage.objects desde PostgreSQL.
 */
export function listStorageObjects(dbUrl) {
  const raw = runPsql(
    dbUrl,
    `SELECT bucket_id, name,
            COALESCE(metadata->>'mimetype', 'application/octet-stream'),
            COALESCE((metadata->>'size')::bigint, -1),
            COALESCE(to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), '')
     FROM storage.objects
     ORDER BY bucket_id, name;`
  );
  if (!raw) return [];
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [bucketId, name, mimeType, sizeStr, updatedAt] = line.split('|');
      return {
        bucketId,
        name,
        mimeType: mimeType || 'application/octet-stream',
        expectedSize: Number(sizeStr),
        updatedAt
      };
    });
}

/**
 * Captura todos los binarios de Storage preservando bucket y ruta exacta, calculando SHA-256.
 * Detecta cambios ocurridos durante la captura comparando el listado pre y post descarga.
 */
export async function captureStorageBinaries({ dbUrl, storageUrl, serviceKey, stagingDir }) {
  const baseUrl = storageUrl.replace(/\/+$/, '');
  const preObjects = listStorageObjects(dbUrl);
  const storageRoot = path.join(stagingDir, 'storage_files');
  fs.mkdirSync(storageRoot, { recursive: true, mode: 0o700 });

  const capturedFiles = [];

  for (const obj of preObjects) {
    // Evitar path traversal en nombres de objeto
    const safeSegments = obj.name.split('/').filter(Boolean);
    if (safeSegments.some((s) => s === '.' || s === '..')) {
      throw new Error(`[STORAGE] Ruta de objeto insegura detectada: "${obj.name}".`);
    }

    const endpoint = `${baseUrl}/storage/v1/object/${encodeURIComponent(obj.bucketId)}/${encodeStoragePath(obj.name)}`;
    const res = await fetch(endpoint, {
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`
      }
    });
    if (!res.ok) {
      throw new Error(
        `[STORAGE] Falló la descarga del objeto "${obj.bucketId}/${obj.name}": HTTP ${res.status}`
      );
    }

    const arrayBuf = await res.arrayBuffer();
    const buf = Buffer.from(arrayBuf);
    if (obj.expectedSize >= 0 && buf.length !== obj.expectedSize) {
      throw new Error(
        `[STORAGE] Tamaño inesperado para "${obj.bucketId}/${obj.name}": esperado ${obj.expectedSize}, recibido ${buf.length}.`
      );
    }

    const relPath = path.join('storage_files', obj.bucketId, ...safeSegments);
    const fullPath = path.join(stagingDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(fullPath, buf, { mode: 0o600 });

    const sha256 = await sha256File(fullPath);
    capturedFiles.push({
      bucketId: obj.bucketId,
      name: obj.name,
      relPath: relPath.split(path.sep).join('/'),
      mimeType: obj.mimeType,
      size: buf.length,
      sha256
    });
  }

  const postObjects = listStorageObjects(dbUrl);
  if (JSON.stringify(preObjects) !== JSON.stringify(postObjects)) {
    throw new Error(
      '[STORAGE] Se detectaron cambios en storage.objects durante la captura. Copia parcial abortada.'
    );
  }

  return capturedFiles;
}

/**
 * Verifica los hashes SHA-256 de los archivos extraídos contra el inventario antes de restaurar,
 * y luego los sube al Storage API destino preservando bucket, ruta y Content-Type.
 */
export async function restoreStorageBinaries({ storageUrl, serviceKey, extractDir, manifest }) {
  const baseUrl = storageUrl.replace(/\/+$/, '');
  const expectedFiles = manifest.storage?.files || [];

  // 1. Verificar integridad completa de todos los archivos ANTES de escribir en el destino
  for (const item of expectedFiles) {
    const filePath = path.join(extractDir, item.relPath);
    if (!fs.existsSync(filePath)) {
      throw new Error(`[RESTORE] Archivo de Storage faltante en el respaldo: "${item.relPath}".`);
    }
    const stat = fs.statSync(filePath);
    if (stat.size !== item.size) {
      throw new Error(
        `[RESTORE] Tamaño alterado en "${item.relPath}": esperado ${item.size}, encontrado ${stat.size}.`
      );
    }
    const actualSha = await sha256File(filePath);
    if (actualSha !== item.sha256) {
      throw new Error(
        `[RESTORE] SHA-256 inválido en "${item.relPath}": posible corrupción o manipulación del respaldo.`
      );
    }
  }

  // 2. Subir cada binario al Storage API del entorno destino
  for (const item of expectedFiles) {
    const filePath = path.join(extractDir, item.relPath);
    const body = fs.readFileSync(filePath);
    const endpoint = `${baseUrl}/storage/v1/object/${encodeURIComponent(item.bucketId)}/${encodeStoragePath(item.name)}`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': item.mimeType || 'application/octet-stream',
        'x-upsert': 'true'
      },
      body
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(
        `[RESTORE] Falló la carga de "${item.bucketId}/${item.name}" en Storage destino: HTTP ${res.status} ${txt}`
      );
    }
  }

  return expectedFiles.length;
}

/**
 * Descarga y verifica los SHA-256 de todos los objetos en el Storage destino.
 */
export async function verifyStorageBinaries({ storageUrl, serviceKey, expectedFiles }) {
  const baseUrl = storageUrl.replace(/\/+$/, '');
  const results = [];

  for (const item of expectedFiles) {
    const endpoint = `${baseUrl}/storage/v1/object/${encodeURIComponent(item.bucketId)}/${encodeStoragePath(item.name)}`;
    const res = await fetch(endpoint, {
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`
      }
    });
    if (!res.ok) {
      throw new Error(
        `[VERIFY] No se pudo leer "${item.bucketId}/${item.name}" en Storage destino: HTTP ${res.status}`
      );
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const crypto = await import('node:crypto');
    const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
    if (actualSha !== item.sha256) {
      throw new Error(
        `[VERIFY] Hash SHA-256 distinto tras restaurar "${item.bucketId}/${item.name}".`
      );
    }
    results.push({ bucketId: item.bucketId, name: item.name, size: buf.length, sha256: actualSha });
  }
  return results;
}
