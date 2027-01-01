#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { assertSafeDirectory } from './lib/guards.mjs';
import { runBackup } from './backup.mjs';

export const DEFAULT_SCHEDULE_CONFIG = Object.freeze({
  enabled: false,
  cron: '0 2 * * *',
  timezone: 'America/Tegucigalpa',
  retention: {
    daily: 7,
    weekly: 4
  }
});

/**
 * Evalúa si la programación automática puede ejecutarse en el entorno actual.
 * Por defecto está DESACTIVADA fuera de QA.
 */
export function assertScheduleAllowed(env = process.env) {
  const jbsEnv = (env.JBS_ENV || '').trim().toLowerCase();
  const enabled = (env.JBS_BACKUP_SCHEDULE_ENABLED || 'false').trim().toLowerCase() === 'true';

  if (jbsEnv !== 'qa') {
    throw new Error(
      `[SCHEDULE] Programación deshabilitada fuera de QA (JBS_ENV="${jbsEnv || 'unset'}").`
    );
  }
  if (!enabled) {
    throw new Error(
      '[SCHEDULE] Programación deshabilitada por defecto (JBS_BACKUP_SCHEDULE_ENABLED != "true").'
    );
  }
}

/**
 * Adquiere un lockfile atómico (O_CREAT | O_EXCL) para evitar ejecuciones solapadas.
 */
export function acquireLock(lockPath) {
  try {
    const fd = fs.openSync(lockPath, 'wx', 0o600);
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
    fs.closeSync(fd);
    return () => {
      try {
        fs.rmSync(lockPath, { force: true });
      } catch {
        // Ignorar en limpieza
      }
    };
  } catch (err) {
    if (err.code === 'EEXIST') {
      let holderInfo = '';
      try {
        const raw = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        if (raw?.pid) {
          try {
            process.kill(raw.pid, 0);
            holderInfo = ` (PID activo ${raw.pid}, iniciado ${raw.startedAt})`;
          } catch {
            holderInfo = ` (PID ${raw.pid})`;
          }
        }
      } catch {
        // Lock ilegible
      }
      throw new Error(`[LOCK] Ejecución simultánea bloqueada: ya existe un respaldo en curso${holderInfo}.`);
    }
    throw err;
  }
}

/**
 * Registra alertas locales estructuradas sin enviar mensajes ni webhooks externos.
 */
export function emitLocalAlert(outDir, { level, event, message, details = {} }) {
  const alertPath = path.join(outDir, 'alerts.jsonl');
  const entry = {
    timestamp: new Date().toISOString(),
    timezone: DEFAULT_SCHEDULE_CONFIG.timezone,
    level,
    event,
    message,
    details,
    externalNotificationSent: false
  };
  fs.appendFileSync(alertPath, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  return entry;
}

function getIsoWeekKeyTegucigalpa(isoDateStr) {
  const d = new Date(isoDateStr);
  const localStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Tegucigalpa',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(d);
  const [y, m, day] = localStr.split('-').map(Number);
  const utcDate = new Date(Date.UTC(y, m - 1, day));
  const dayNum = utcDate.getUTCDay() || 7;
  utcDate.setUTCDate(utcDate.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utcDate.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((utcDate - yearStart) / 86400000 + 1) / 7);
  return `${utcDate.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

/**
 * Simula la política de retención (7 diarios + 4 semanales) SIN eliminar archivos reales.
 */
export function simulateRetentionRotation(entries, { daily = 7, weekly = 4 } = {}) {
  const sorted = [...entries].sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  );

  const keepDaily = [];
  const keepWeekly = [];
  const wouldExpire = [];
  const seenWeeks = new Set();

  for (const item of sorted) {
    if (keepDaily.length < daily) {
      keepDaily.push(item);
      seenWeeks.add(getIsoWeekKeyTegucigalpa(item.timestamp));
      continue;
    }
    const weekKey = getIsoWeekKeyTegucigalpa(item.timestamp);
    if (!seenWeeks.has(weekKey) && keepWeekly.length < weekly) {
      seenWeeks.add(weekKey);
      keepWeekly.push({ ...item, weekKey });
    } else {
      wouldExpire.push({ ...item, weekKey });
    }
  }

  return {
    policy: { daily, weekly, timezone: DEFAULT_SCHEDULE_CONFIG.timezone },
    totalEvaluated: sorted.length,
    keepDaily,
    keepWeekly,
    wouldExpire,
    deletedCount: 0 // Nunca elimina archivos existentes
  };
}

export async function runScheduledBackup({
  projectRef,
  dbUrl,
  storageUrl,
  outDir,
  keyFile = null,
  serviceKeyFile = null,
  holdLockMs = 0,
  simulateFailure = false
}) {
  assertScheduleAllowed(process.env);
  const safeOutDir = assertSafeDirectory(outDir, { createIfMissing: true });
  const lockPath = path.join(safeOutDir, '.backup-schedule.lock');
  const releaseLock = acquireLock(lockPath);

  try {
    if (holdLockMs > 0) {
      await new Promise((r) => setTimeout(r, holdLockMs));
    }
    if (simulateFailure) {
      throw new Error('Fallo simulado durante el respaldo programado');
    }

    const result = await runBackup({
      projectRef,
      dbUrl,
      storageUrl,
      outDir: safeOutDir,
      keyFile,
      serviceKeyFile
    });

    const alert = emitLocalAlert(safeOutDir, {
      level: 'INFO',
      event: 'BACKUP_SUCCESS',
      message: `Respaldo programado completado: ${result.metaSummary.archive}`,
      details: {
        sha256: result.metaSummary.sha256,
        durationMs: result.metaSummary.durationMs
      }
    });

    return { status: 'OK', result, alert };
  } catch (err) {
    emitLocalAlert(safeOutDir, {
      level: 'ERROR',
      event: 'BACKUP_FAILED',
      message: err.message,
      details: { preservedPreviousBackups: true }
    });
    throw err;
  } finally {
    releaseLock();
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      'print-config': { type: 'boolean', default: false },
      'run-once': { type: 'boolean', default: false },
      'simulate-rotation': { type: 'boolean', default: false },
      'project-ref': { type: 'string' },
      'db-url': { type: 'string' },
      'storage-url': { type: 'string' },
      'out-dir': { type: 'string' },
      'key-file': { type: 'string' },
      'service-key-file': { type: 'string' },
      'hold-lock-ms': { type: 'string' }
    }
  });

  if (values['print-config']) {
    console.log(JSON.stringify(DEFAULT_SCHEDULE_CONFIG, null, 2));
    return;
  }

  if (values['simulate-rotation']) {
    const safeOutDir = assertSafeDirectory(values['out-dir'], { createIfMissing: false, mustExist: true });
    const metas = fs
      .readdirSync(safeOutDir)
      .filter((f) => f.endsWith('.meta.json'))
      .map((f) => {
        const parsed = JSON.parse(fs.readFileSync(path.join(safeOutDir, f), 'utf8'));
        return {
          archive: parsed.archive || f,
          timestamp: parsed.timestamps?.utc || new Date().toISOString()
        };
      });
    const simulation = simulateRetentionRotation(metas, DEFAULT_SCHEDULE_CONFIG.retention);
    emitLocalAlert(safeOutDir, {
      level: 'INFO',
      event: 'ROTATION_SIMULATION',
      message: `Simulación de rotación: ${simulation.keepDaily.length} diarios, ${simulation.keepWeekly.length} semanales, ${simulation.wouldExpire.length} expirarían (0 eliminados).`,
      details: { deletedCount: 0 }
    });
    console.log(JSON.stringify(simulation, null, 2));
    return;
  }

  if (values['run-once']) {
    const res = await runScheduledBackup({
      projectRef: values['project-ref'],
      dbUrl: values['db-url'],
      storageUrl: values['storage-url'],
      outDir: values['out-dir'],
      keyFile: values['key-file'] || null,
      serviceKeyFile: values['service-key-file'] || null,
      holdLockMs: Number(values['hold-lock-ms'] || 0)
    });
    console.log(JSON.stringify(res.result.metaSummary, null, 2));
    return;
  }

  console.error('Especifica --print-config, --run-once o --simulate-rotation.');
  process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
