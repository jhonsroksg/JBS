# Automatización Administrativa Interna — JOA BABY SHOP (Misión 24)

## Alcance y límites operativos
- **Solo lectura:** Las tareas aquí definidas (`daily-sales-summary` e `inventory-replenishment-report`) únicamente calculan resúmenes internos. **Nunca** modifican precios, pedidos, pagos ni existencias.
- **Sin credenciales en frontend:** Todo corre en Node.js fuera de `toy-store-inventory/src/`.
- **Desactivada por defecto:** No instala `cron`, `launchd`, GitHub Actions ni webhooks. Cualquier programación permanente, servicio de pago o notificación externa requiere autorización independiente.
- **Zona horaria:** `America/Tegucigalpa` (`UTC-6` fijo).
- **Idempotencia y concurrencia:** Cada ejecución usa un identificador único `<tarea>::<YYYY-MM-DD>`, un lockfile atómico (`O_CREAT | O_EXCL`, `0o600`) y escritura atómica de `state.json`.

## Instalación / Preparación en QA local
1. Crear una carpeta de estado externa al repositorio Git (permisos `0700`):
   ```bash
   mkdir -p -m 700 "$HOME/jbs-qa-automation-state"
   ```
2. Ejecutar en modo simulación (`dry-run`, no altera `state.json`):
   ```bash
   node scripts/automation/run.mjs \
     --task daily-sales-summary \
     --mode dry-run \
     --period 2027-01-10 \
     --state-dir "$HOME/jbs-qa-automation-state" \
     --fixture /ruta/a/fixture-qa.json
   ```
3. Ejecutar en modo manual persistente (`manual`, registra resultado único por período):
   ```bash
   node scripts/automation/run.mjs \
     --task inventory-replenishment-report \
     --mode manual \
     --period 2027-01-10 \
     --state-dir "$HOME/jbs-qa-automation-state" \
     --fixture /ruta/a/fixture-qa.json
   ```

## Pausa, reanudación y desactivación
- **Pausar una tarea:**
  ```bash
  node scripts/automation/run.mjs --task daily-sales-summary --state-dir "$HOME/jbs-qa-automation-state" --pause
  ```
- **Reanudar una tarea:**
  ```bash
  node scripts/automation/run.mjs --task daily-sales-summary --state-dir "$HOME/jbs-qa-automation-state" --resume
  ```
- **Desactivación completa:** Como no se instalan tareas en `crontab` ni `launchd`, basta pausar las tareas o eliminar el directorio de estado local.

## Diagnóstico
- **Consultar estado actual y última ejecución correcta:**
  ```bash
  node scripts/automation/run.mjs --state-dir "$HOME/jbs-qa-automation-state" --status
  ```
- **Revisar registro sanitizado (sin PII ni secretos):**
  ```bash
  tail -n 20 "$HOME/jbs-qa-automation-state/runs.jsonl"
  ```
- **Lock huérfano tras caída abrupta del proceso:** verificar que no exista un proceso activo con el PID guardado en `.lock_*` antes de remover el archivo de bloqueo.
