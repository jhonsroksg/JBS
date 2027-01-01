import crypto from 'node:crypto';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

/**
 * Calcula el hash SHA-256 de un archivo mediante stream.
 */
export function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Cifra un archivo usando OpenSSL (AES-256-CBC + PBKDF2 SHA-256, 100k iteraciones).
 * La clave se pasa por variable de entorno aislada al subproceso, nunca en argumentos ni logs.
 */
export function encryptFile(inputPath, outputPath, key) {
  const res = spawnSync(
    'openssl',
    [
      'enc',
      '-aes-256-cbc',
      '-pbkdf2',
      '-iter',
      '100000',
      '-salt',
      '-in',
      inputPath,
      '-out',
      outputPath,
      '-pass',
      'env:JBS_ENC_PASS'
    ],
    {
      env: { ...process.env, JBS_ENC_PASS: key },
      encoding: 'utf8'
    }
  );
  if (res.status !== 0) {
    throw new Error(`[CRYPTO] Error al cifrar el respaldo con OpenSSL: ${(res.stderr || '').trim()}`);
  }
  fs.chmodSync(outputPath, 0o600);
}

/**
 * Descifra un archivo cifrado con OpenSSL.
 * Falla de forma clara si la clave es incorrecta o el archivo fue alterado.
 */
export function decryptFile(inputPath, outputPath, key) {
  const res = spawnSync(
    'openssl',
    [
      'enc',
      '-d',
      '-aes-256-cbc',
      '-pbkdf2',
      '-iter',
      '100000',
      '-in',
      inputPath,
      '-out',
      outputPath,
      '-pass',
      'env:JBS_ENC_PASS'
    ],
    {
      env: { ...process.env, JBS_ENC_PASS: key },
      encoding: 'utf8'
    }
  );
  if (res.status !== 0) {
    throw new Error(
      '[CRYPTO] Error al descifrar el respaldo: clave incorrecta o archivo cifrado dañado/alterado.'
    );
  }
}
