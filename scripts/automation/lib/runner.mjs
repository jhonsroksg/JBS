import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const AUTOMATION_TIMEZONE = 'America/Tegucigalpa';
export const DEFAULT_MAX_RETRIES = 2;

const SENSITIVE_KEY_RE = /(email|phone|tel|address|password|secret|token|api_?key|service_?key|private_?key|anon_?key|authorization|cookie|jwt)/i;

/**
 * Retorna la fecha YYYY-MM-DD vigente en America/Tegucigalpa (UTC-6 sin DST).
 */
export function getTegucigalpaPeriodKey(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) {
    throw new Error('Fecha inválida para calcular período en America/Tegucigalpa.');
  }
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: AUTOMATION_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

/**
 * Convierte YYYY-MM-DD en rango [start, end] exacto para America/Tegucigalpa (-06:00).
 */
export function getTegucigalpaDayBounds(periodKey) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(periodKey || ''))) {
    throw new Error(`Formato de período inválido: "${periodKey}" (esperado YYYY-MM-DD).`);
  }
  return {
    from: new Date(`${periodKey}T00:00:00.000-06:00`),
    to: new Date(`${periodKey}T23:59:59.999-06:00`),
  };
}

/**
 * Identificador único determinístico por tarea y período.
 */
export function buildTaskRunId(taskName, periodKey) {
  return `${taskName}::${periodKey}`;
}

/**
 * Elimina recursivamente campos sensibles o PII antes de persistir logs.
 */
export function sanitizeLogData(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeLogData(item));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeLogData(v);
      }
    }
    return out;
  }
  return value;
}

/**
 * Valida que el directorio de estado sea seguro y externo al repositorio Git.
 */
export function assertSafeStateDir(stateDir) {
  if (!stateDir || typeof stateDir !== 'string') {
    throw new Error('[GUARD] Debe especificar --state-dir explícitamente.');
  }
  const resolved = path.resolve(stateDir);
  if (resolved === '/' || resolved === '/tmp' || resolved === '/private/tmp') {
    throw new Error(`[GUARD] Directorio de estado inseguro: ${resolved}`);
  }
  // Verificar que no esté dentro de un repositorio Git
  let curr = resolved;
  while (curr !== path.dirname(curr)) {
    if (fs.existsSync(path.join(curr, '.git'))) {
      throw new Error(`[GUARD] El directorio de estado no puede residir dentro de un repositorio Git: ${resolved}`);
    }
    curr = path.dirname(curr);
  }
  fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
  return resolved;
}

function getStateFilePath(stateDir) {
  return path.join(stateDir, 'state.json');
}

export function readAutomationState(stateDir) {
  const filePath = getStateFilePath(stateDir);
  if (!fs.existsSync(filePath)) {
    return { version: 1, tasks: {} };
  }
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return { version: 1, tasks: raw?.tasks || {} };
}

function writeAutomationStateAtomic(stateDir, state) {
  const filePath = getStateFilePath(stateDir);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

function appendRunLog(stateDir, entry) {
  const logPath = path.join(stateDir, 'runs.jsonl');
  const safeEntry = sanitizeLogData(entry);
  fs.appendFileSync(logPath, `${JSON.stringify(safeEntry)}\n`, { mode: 0o600 });
}

export function acquireTaskLock(stateDir, runId) {
  const safeName = runId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const lockPath = path.join(stateDir, `.lock_${safeName}`);
  try {
    const fd = fs.openSync(lockPath, 'wx', 0o600);
    fs.writeFileSync(fd, JSON.stringify({ runId, pid: process.pid, startedAt: new Date().toISOString() }));
    fs.closeSync(fd);
    return () => {
      try {
        fs.rmSync(lockPath, { force: true });
      } catch {
        // Ignorar al liberar
      }
    };
  } catch (err) {
    if (err.code === 'EEXIST') {
      throw new Error(`[LOCK] Ejecución simultánea bloqueada para ${runId}.`);
    }
    throw err;
  }
}

export function pauseTask(stateDir, taskName, reason = 'Pausa administrativa manual') {
  const safeDir = assertSafeStateDir(stateDir);
  const state = readAutomationState(safeDir);
  const prev = state.tasks[taskName] || { paused: false, lastSuccess: null, lastFailure: null, completedPeriods: {} };
  state.tasks[taskName] = {
    ...prev,
    paused: true,
    pausedAt: new Date().toISOString(),
    pauseReason: sanitizeLogData(reason),
  };
  writeAutomationStateAtomic(safeDir, state);
  return state.tasks[taskName];
}

export function resumeTask(stateDir, taskName) {
  const safeDir = assertSafeStateDir(stateDir);
  const state = readAutomationState(safeDir);
  const prev = state.tasks[taskName] || { paused: false, lastSuccess: null, lastFailure: null, completedPeriods: {} };
  state.tasks[taskName] = {
    ...prev,
    paused: false,
    resumedAt: new Date().toISOString(),
  };
  writeAutomationStateAtomic(safeDir, state);
  return state.tasks[taskName];
}

/**
 * Ejecuta una tarea administrativa de solo lectura con:
 * - Idempotencia por (taskName, periodKey)
 * - Bloqueo de concurrencia por lockfile atómico
 * - Reintentos limitados ante fallo transitorio
 * - Soporte para pausa, recuperación y simulación (dry-run)
 * - Registro sanitizado sin PII ni credenciales
 */
export async function executeAutomatedTask({
  taskName,
  periodKey,
  stateDir,
  mode = 'manual',
  maxRetries = DEFAULT_MAX_RETRIES,
  handler,
}) {
  if (!taskName || typeof handler !== 'function') {
    throw new Error('Se requiere taskName y una función handler válida.');
  }
  const safeDir = assertSafeStateDir(stateDir);
  const resolvedPeriod = periodKey || getTegucigalpaPeriodKey(new Date());
  getTegucigalpaDayBounds(resolvedPeriod); // Valida formato YYYY-MM-DD
  const runId = buildTaskRunId(taskName, resolvedPeriod);
  const isDryRun = mode === 'dry-run';
  const boundedRetries = Math.max(0, Math.min(5, Math.trunc(Number(maxRetries ?? DEFAULT_MAX_RETRIES))));

  const stateBefore = readAutomationState(safeDir);
  const taskState = stateBefore.tasks[taskName] || {
    paused: false,
    lastSuccess: null,
    lastFailure: null,
    completedPeriods: {},
  };

  if (taskState.paused) {
    const pausedResult = {
      status: 'PAUSED',
      runId,
      taskName,
      periodKey: resolvedPeriod,
      mode,
      reason: taskState.pauseReason || 'Tarea pausada',
    };
    appendRunLog(safeDir, { timestamp: new Date().toISOString(), ...pausedResult });
    return pausedResult;
  }

  if (!isDryRun && taskState.completedPeriods?.[resolvedPeriod]) {
    const existing = taskState.completedPeriods[resolvedPeriod];
    const skipped = {
      status: 'SKIPPED_ALREADY_COMPLETED',
      runId,
      taskName,
      periodKey: resolvedPeriod,
      mode,
      result: existing.result,
      resultHash: existing.resultHash,
    };
    appendRunLog(safeDir, { timestamp: new Date().toISOString(), ...skipped, result: undefined });
    return skipped;
  }

  const releaseLock = acquireTaskLock(safeDir, runId);
  const startedMs = Date.now();

  try {
    let lastError = null;
    let attempts = 0;

    while (attempts <= boundedRetries) {
      attempts += 1;
      try {
        const rawResult = await handler({
          taskName,
          periodKey: resolvedPeriod,
          runId,
          mode,
          attempt: attempts,
        });
        const cleanResult = sanitizeLogData(rawResult);
        const resultHash = crypto
          .createHash('sha256')
          .update(JSON.stringify(cleanResult))
          .digest('hex');
        const completedAt = new Date().toISOString();
        const durationMs = Date.now() - startedMs;

        if (!isDryRun) {
          const freshState = readAutomationState(safeDir);
          const freshTask = freshState.tasks[taskName] || {
            paused: false,
            lastSuccess: null,
            lastFailure: null,
            completedPeriods: {},
          };
          freshTask.completedPeriods[resolvedPeriod] = {
            runId,
            periodKey: resolvedPeriod,
            completedAt,
            attempts,
            resultHash,
            result: cleanResult,
          };
          freshTask.lastSuccess = {
            runId,
            periodKey: resolvedPeriod,
            completedAt,
            attempts,
            resultHash,
          };
          freshState.tasks[taskName] = freshTask;
          writeAutomationStateAtomic(safeDir, freshState);
        }

        const outcome = {
          status: isDryRun ? 'DRY_RUN_OK' : 'COMPLETED',
          runId,
          taskName,
          periodKey: resolvedPeriod,
          mode,
          attempts,
          durationMs,
          resultHash,
          result: cleanResult,
        };
        appendRunLog(safeDir, { timestamp: completedAt, ...outcome, result: undefined });
        return outcome;
      } catch (err) {
        lastError = err;
      }
    }

    const failedAt = new Date().toISOString();
    const durationMs = Date.now() - startedMs;
    const errorMessage = sanitizeLogData(lastError?.message || 'Error desconocido en tarea');

    if (!isDryRun) {
      const freshState = readAutomationState(safeDir);
      const freshTask = freshState.tasks[taskName] || {
        paused: false,
        lastSuccess: null,
        lastFailure: null,
        completedPeriods: {},
      };
      // Preservar lastSuccess previo y NO marcar completedPeriods
      freshTask.lastFailure = {
        runId,
        periodKey: resolvedPeriod,
        failedAt,
        attempts,
        error: errorMessage,
      };
      freshState.tasks[taskName] = freshTask;
      writeAutomationStateAtomic(safeDir, freshState);
    }

    const failedOutcome = {
      status: 'FAILED',
      runId,
      taskName,
      periodKey: resolvedPeriod,
      mode,
      attempts,
      durationMs,
      error: errorMessage,
    };
    appendRunLog(safeDir, { timestamp: failedAt, ...failedOutcome });
    return failedOutcome;
  } finally {
    releaseLock();
  }
}
