import fs from 'node:fs';
import path from 'node:path';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const DEFAULT_ALLOWED_PROJECTS = ['jbs-qa-1231', 'jbs-qa-src', 'jbs-qa-dst'];
const FORBIDDEN_SYSTEM_PREFIXES = ['/etc', '/usr', '/bin', '/sbin', '/System', '/Library', '/private/etc'];

/**
 * Valida que una URL (PostgreSQL o HTTP/Supabase) apunte exclusivamente a loopback local.
 * Rechaza cualquier host remoto, dominio público o IP no local.
 */
export function assertLocalUrl(rawUrl, label = 'URL') {
  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new Error(`[GUARD] ${label} es obligatoria.`);
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`[GUARD] ${label} inválida: no se pudo analizar la URL.`);
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(hostname)) {
    throw new Error(
      `[GUARD] Destino no local rechazado para ${label}: "${hostname}". Solo se permiten destinos locales (127.0.0.1, localhost, ::1).`
    );
  }
  return parsed;
}

/**
 * Valida que el identificador de proyecto esté explícitamente en la lista blanca local permitida.
 */
export function assertAllowedProject(projectRef, allowedProjectsOverride = null) {
  if (!projectRef || typeof projectRef !== 'string' || !/^[a-z0-9-]+$/i.test(projectRef.trim())) {
    throw new Error('[GUARD] --project-ref es obligatorio y debe contener solo caracteres alfanuméricos y guiones.');
  }
  const cleanRef = projectRef.trim();
  const envAllowed = process.env.JBS_ALLOWED_LOCAL_PROJECTS
    ? process.env.JBS_ALLOWED_LOCAL_PROJECTS.split(',').map((s) => s.trim()).filter(Boolean)
    : DEFAULT_ALLOWED_PROJECTS;
  const allowed = Array.isArray(allowedProjectsOverride) && allowedProjectsOverride.length > 0
    ? allowedProjectsOverride
    : envAllowed;

  if (!allowed.includes(cleanRef)) {
    throw new Error(
      `[GUARD] Proyecto no permitido: "${cleanRef}". Proyectos locales permitidos: ${allowed.join(', ')}.`
    );
  }
  return cleanRef;
}

/**
 * Comprueba si una ruta está dentro de un repositorio Git (buscando .git hacia arriba).
 */
export function isInsideGitRepo(targetPath) {
  let current = path.resolve(targetPath);
  while (true) {
    if (fs.existsSync(path.join(current, '.git'))) {
      return true;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return false;
}

/**
 * Valida que un directorio de trabajo/respaldo sea seguro:
 * - No puede estar vacío, ser raíz '/' ni rutas del sistema.
 * - No puede contener traversal ('..') sin resolver ni estar dentro de un repositorio Git.
 * - No puede ser un enlace simbólico.
 * - Debe tener permisos estrictos (0700 / sin acceso para grupo u otros).
 */
export function assertSafeDirectory(dirPath, { createIfMissing = true, mustExist = false } = {}) {
  if (!dirPath || typeof dirPath !== 'string') {
    throw new Error('[GUARD] La ruta del directorio es obligatoria.');
  }
  const resolved = path.resolve(dirPath);
  if (resolved === '/' || resolved === '/tmp' || resolved === '/private/tmp' || resolved === '/var/tmp') {
    throw new Error(
      `[GUARD] Carpeta insegura rechazada: "${resolved}". Usa un subdirectorio privado dedicado (ej. /tmp/jbs-backups).`
    );
  }
  for (const prefix of FORBIDDEN_SYSTEM_PREFIXES) {
    if (resolved === prefix || resolved.startsWith(`${prefix}/`)) {
      throw new Error(`[GUARD] Carpeta de sistema rechazada: "${resolved}".`);
    }
  }
  if (isInsideGitRepo(resolved)) {
    throw new Error(
      `[GUARD] Carpeta insegura rechazada: "${resolved}" está dentro de un repositorio Git. Nunca guardes respaldos dentro del repositorio.`
    );
  }

  if (fs.existsSync(resolved)) {
    const lstat = fs.lstatSync(resolved);
    if (lstat.isSymbolicLink()) {
      throw new Error(`[GUARD] Carpeta insegura rechazada: "${resolved}" es un enlace simbólico.`);
    }
    if (!lstat.isDirectory()) {
      throw new Error(`[GUARD] La ruta "${resolved}" existe pero no es un directorio.`);
    }
    const mode = lstat.mode & 0o777;
    if ((mode & 0o077) !== 0) {
      throw new Error(
        `[GUARD] Carpeta insegura rechazada: "${resolved}" tiene permisos demasiado abiertos (${mode.toString(8)}). Debe ser 0700.`
      );
    }
  } else {
    if (mustExist) {
      throw new Error(`[GUARD] El directorio requerido no existe: "${resolved}".`);
    }
    if (createIfMissing) {
      fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
      fs.chmodSync(resolved, 0o700);
    }
  }
  return resolved;
}

/**
 * Obtiene la clave de cifrado externa al archivo de respaldo.
 * Puede provenir de --key-file (con permisos 0600/0400 fuera de Git) o de JBS_BACKUP_KEY.
 */
export function resolveExternalKey({ keyFile = null, envVarName = 'JBS_BACKUP_KEY', minLength = 16 } = {}) {
  if (keyFile) {
    const resolved = path.resolve(keyFile);
    if (isInsideGitRepo(resolved)) {
      throw new Error('[GUARD] El archivo de clave no puede estar dentro del repositorio Git.');
    }
    if (!fs.existsSync(resolved)) {
      throw new Error(`[GUARD] El archivo de clave no existe: "${resolved}".`);
    }
    const lstat = fs.lstatSync(resolved);
    if (lstat.isSymbolicLink()) {
      throw new Error('[GUARD] El archivo de clave no puede ser un enlace simbólico.');
    }
    const mode = lstat.mode & 0o777;
    if ((mode & 0o077) !== 0) {
      throw new Error(
        `[GUARD] Permisos inseguros en archivo de clave (${mode.toString(8)}). Debe ser 0600 o 0400.`
      );
    }
    const value = fs.readFileSync(resolved, 'utf8').trim();
    if (value.length < minLength) {
      throw new Error(`[GUARD] La clave en "${resolved}" es demasiado corta (mínimo ${minLength} caracteres).`);
    }
    return value;
  }

  const envVal = process.env[envVarName]?.trim();
  if (!envVal || envVal.length < minLength) {
    throw new Error(
      `[GUARD] Falta clave externa de cifrado (${envVarName} o --key-file, mínimo ${minLength} caracteres).`
    );
  }
  return envVal;
}

/**
 * Obtiene el token/clave de servicio local desde archivo seguro o variable de entorno.
 */
export function resolveServiceKey({ serviceKeyFile = null, envVarName = 'JBS_SUPABASE_SERVICE_KEY' } = {}) {
  if (serviceKeyFile) {
    return resolveExternalKey({ keyFile: serviceKeyFile, minLength: 10 });
  }
  const val = process.env[envVarName]?.trim();
  if (!val) {
    throw new Error(`[GUARD] Falta la clave de servicio local (${envVarName} o --service-key-file).`);
  }
  return val;
}
