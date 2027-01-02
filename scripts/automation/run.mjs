#!/usr/bin/env node
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import {
  executeAutomatedTask,
  getTegucigalpaPeriodKey,
  pauseTask,
  resumeTask,
  readAutomationState,
  assertSafeStateDir,
} from './lib/runner.mjs';
import { buildDailySalesSummary, buildInventoryReplenishmentSummary } from './tasks.mjs';

const VALID_TASKS = new Set(['daily-sales-summary', 'inventory-replenishment-report']);

async function main() {
  const { values } = parseArgs({
    options: {
      task: { type: 'string' },
      mode: { type: 'string', default: 'dry-run' },
      period: { type: 'string' },
      'state-dir': { type: 'string' },
      fixture: { type: 'string' },
      'max-retries': { type: 'string', default: '2' },
      pause: { type: 'boolean', default: false },
      resume: { type: 'boolean', default: false },
      status: { type: 'boolean', default: false },
    },
  });

  const stateDir = values['state-dir'];
  if (!stateDir) {
    console.error('Uso: node scripts/automation/run.mjs --task <nombre> --state-dir <carpeta-segura> [--mode manual|dry-run] [--period YYYY-MM-DD] [--fixture data.json]');
    process.exit(1);
  }

  if (values.status) {
    const safeDir = assertSafeStateDir(stateDir);
    console.log(JSON.stringify(readAutomationState(safeDir), null, 2));
    return;
  }

  if (!VALID_TASKS.has(values.task)) {
    console.error(`Tarea inválida: "${values.task}". Válidas: ${[...VALID_TASKS].join(', ')}`);
    process.exit(1);
  }

  if (values.pause) {
    const res = pauseTask(stateDir, values.task);
    console.log(JSON.stringify({ action: 'paused', task: values.task, state: res }, null, 2));
    return;
  }

  if (values.resume) {
    const res = resumeTask(stateDir, values.task);
    console.log(JSON.stringify({ action: 'resumed', task: values.task, state: res }, null, 2));
    return;
  }

  if (!values.fixture) {
    console.error('En modo local/QA se requiere --fixture <ruta.json> con datos ficticios o exportados de solo lectura.');
    process.exit(1);
  }

  const fixtureData = JSON.parse(fs.readFileSync(values.fixture, 'utf8'));
  const periodKey = values.period || getTegucigalpaPeriodKey(new Date());

  const outcome = await executeAutomatedTask({
    taskName: values.task,
    periodKey,
    stateDir,
    mode: values.mode === 'manual' ? 'manual' : 'dry-run',
    maxRetries: Number(values['max-retries'] || 2),
    handler: async ({ periodKey: pk }) => {
      if (values.task === 'daily-sales-summary') {
        return buildDailySalesSummary(fixtureData.orders || [], pk);
      }
      return buildInventoryReplenishmentSummary(
        fixtureData.products || [],
        fixtureData.kardex || [],
        { periodKey: pk }
      );
    },
  });

  console.log(JSON.stringify(outcome, null, 2));
  if (outcome.status === 'FAILED') process.exit(1);
}

main().catch((err) => {
  console.error(`[AUTOMATION_ERROR] ${err.message}`);
  process.exit(1);
});
