# Operación de Respaldos y Restauración · JOA Baby Shop (JBS)

> **Separación de responsabilidades:** Estos scripts operativos (`scripts/backups/`) son herramientas de línea de comandos para infraestructura local/QA y están completamente separados de la aplicación React (`toy-store-inventory/src/`).

---

## 1. Alcance del Respaldo

### Qué incluye
- **Roles sin contraseñas** (`roles.sql` vía `pg_dumpall --globals-only --no-role-passwords`), aplicados de forma idempotente.
- **Esquema `public`** (`schema_public.sql`): tablas, vistas (`products_public`, etc.), secuencias, tipos, índices, restricciones, funciones, disparadores, políticas **RLS** y permisos (`GRANT`/`REVOKE`).
- **Disparadores en `auth`** (`auth_triggers.sql`): p. ej. `on_auth_user_created` sobre `auth.users`.
- **Datos de aplicación** (`data_public.sql`): todas las filas de `public` y los valores actuales de secuencias (`setval`).
- **Partes compatibles de Auth** (`data_auth_compat.sql`): `auth.users`, `auth.identities`, `auth.mfa_factors`, `auth.mfa_amr_claims`.
- **Metadatos y binarios de Storage**: `storage.buckets` + descarga íntegra de binarios desde el Storage API conservando bucket, ruta exacta y `Content-Type`, verificados con **SHA-256**.
- **Inventario (`manifest.json`)**: versión de código (`git rev-parse HEAD`), hora UTC y `America/Tegucigalpa`, conteos por tabla, valores de secuencias, listado de objetos y SHA-256 de cada artefacto.
- **Cifrado externo**: OpenSSL `AES-256-CBC` con `PBKDF2` (`-iter 100000`), usando una clave externa (`--key-file` con permisos `0600` fuera de Git o variable `JBS_BACKUP_KEY`).

### Exclusiones, secretos y configuración externa a recuperar por separado
1. **Contraseñas y hashes de roles de PostgreSQL** (`--no-role-passwords`).
2. **Sesiones activas y tokens efímeros**: `auth.sessions`, `auth.refresh_tokens`, `auth.flow_state`, `auth.one_time_tokens`, `auth.audit_log_entries`.
3. **Secretos de instancia Supabase**: `JWT_SECRET`, `ANON_KEY`, `SERVICE_ROLE_KEY`, claves de `pgsodium`/Vault.
4. **Secretos de Edge Functions y terceros**: `RESEND_API_KEY`, `ORDER_WEBHOOK_SECRET`, variables de entorno en Vercel.
5. **Infraestructura externa**: registros DNS, certificados TLS, despliegue de Edge Functions y configuración de proyectos en Vercel/Supabase.

---

## 2. Guardias de Seguridad

Tanto `backup.mjs` como `restore.mjs` rechazan automáticamente:
- Destinos no locales (solo `127.0.0.1`, `localhost`, `::1`).
- Proyectos fuera de la lista blanca local permitida (`--project-ref`).
- Directorios inseguros (dentro del repositorio Git, raíz `/`, `/tmp` abierto, enlaces simbólicos o permisos abiertos a grupo/otros distintos de `0700`).
- Bases de datos destino **no vacías** durante la restauración.
- Copias parciales o alteradas (detección de cambios pre/post captura y validación estricta de SHA-256 antes de tocar el destino).

---

## 3. Uso en QA (Entorno Local)

### Respaldo manual
```bash
node scripts/backups/backup.mjs \
  --project-ref jbs-qa-src \
  --db-url postgresql://postgres:postgres@127.0.0.1:57422/postgres \
  --storage-url http://127.0.0.1:57421 \
  --out-dir /tmp/jbs-backups-qa \
  --key-file /tmp/jbs-qa-secrets/backup.key \
  --service-key-file /tmp/jbs-qa-secrets/service.key
```

### Restauración en base vacía
```bash
node scripts/backups/restore.mjs \
  --project-ref jbs-qa-dst \
  --db-url postgresql://postgres:postgres@127.0.0.1:57522/postgres \
  --storage-url http://127.0.0.1:57521 \
  --archive /tmp/jbs-backups-qa/jbs-backup-jbs-qa-src-....tar.gz.enc \
  --work-dir /tmp/jbs-restore-work \
  --key-file /tmp/jbs-qa-secrets/backup.key \
  --service-key-file /tmp/jbs-qa-secrets/service.key
```

---

## 4. Programación, Desactivación y Conciliación

- **Configuración propuesta:** diario a las `02:00` (`America/Tegucigalpa`, cron `0 2 * * *`), retención de **7 diarios y 4 semanales**.
- **Desactivada por defecto fuera de QA:** requiere `JBS_ENV=qa` y `JBS_BACKUP_SCHEDULE_ENABLED=true`.
- **Desactivar el programador inmediatamente:** establecer `JBS_BACKUP_SCHEDULE_ENABLED=false` (o eliminar la variable / tarea cron del sistema).
- **Evitar solapamientos:** lockfile atómico (`.backup-schedule.lock` con `O_CREAT | O_EXCL`). Ante fallo, se registra alerta local en `alerts.jsonl` y se conserva intacta la última copia válida.

### Conciliación de operaciones posteriores al respaldo (RPO)
Si ocurre un incidente después del último respaldo válido (p. ej. respaldo a las `02:00` y fallo a las `14:00`):
1. **Ventana de pérdida potencial (RPO):** todas las mutaciones confirmadas entre la hora del respaldo (`timestamps.tegucigalpa` en `manifest.json`) y el instante del fallo.
2. **Restauración limpia:** restaurar el último archivo verificado en una instancia vacía.
3. **Reconciliación manual sin sobrescribir operaciones posteriores:**
   - Contrastar correos de confirmación en **Resend** / bandeja de tienda (`orders`, `layaways`) emitidos después de `timestamps.tegucigalpa`.
   - Contrastar comprobantes de transferencia/depósito recibidos por WhatsApp posteriores al corte.
   - Reingresar o ajustar pedidos/apartados faltantes usando las funciones atómicas (`create_order_atomic` / `update_order_atomic`) para que el inventario y `inventory_revision` queden consistentes.
   - Verificar imágenes de productos nuevos subidos tras el corte y volver a cargarlos si faltan en Storage.

---

## 5. Qué falta para automatizar en Producción (sin activarlo)
1. **Almacenamiento externo inmutable (WORM / Object Lock):** subir copias cifradas fuera del servidor local (p. ej. S3 / Backblaze B2 con bloqueo de objetos y lifecycle de 7 diarios / 4 semanales).
2. **Gestión de secretos (KMS / Secrets Manager):** almacenar la clave de cifrado y credenciales de servicio en un gestor de secretos con rotación periódica.
3. **Orquestador en servidor:** configurar `systemd timer` / GitHub Actions self-hosted / runner seguro con `pg_dump` de la misma versión mayor que producción y `Point-in-Time Recovery (PITR)` de Supabase Pro para RPO cercano a cero.
4. **Alertas operativas reales:** conectar `emitLocalAlert` a un canal de monitoreo (Slack/PagerDuty/correo administrativo) tras validar en QA.
5. **Pruebas periódicas de restauración automática:** verificar mensualmente la restauración en una instancia efímera y contrastar checksums.
