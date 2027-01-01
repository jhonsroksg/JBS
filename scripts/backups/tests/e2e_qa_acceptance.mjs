#!/usr/bin/env node
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { runBackup } from '../backup.mjs';
import { runRestore } from '../restore.mjs';
import { runScheduledBackup, simulateRetentionRotation } from '../schedule.mjs';
import { encryptFile, decryptFile, sha256File } from '../lib/crypto.mjs';
import { collectDatabaseSnapshot, runPsql, runPsqlFile } from '../lib/postgres.mjs';

const JWT_SECRET = 'super-secret-jwt-token-with-at-least-32-characters-long';

function signJwt(role) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ iss: 'supabase-demo', role, exp: 1983812996 })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${sig}`;
}

const ANON_KEY = signJwt('anon');
const SERVICE_KEY = signJwt('service_role');

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', ...opts });
}

async function waitForHttp(url, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.status < 500) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timeout esperando ${url}`);
}

async function waitForPg(dbUrl, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      runPsql(dbUrl, 'SELECT 1;');
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error(`Timeout esperando Postgres en ${dbUrl}`);
}

function buildKongYml(stackName) {
  return `_format_version: "1.1"
services:
  - name: auth-v1
    url: http://${stackName}-auth:9999/
    routes:
      - name: auth-v1-all
        strip_path: true
        paths:
          - /auth/v1/
    plugins:
      - name: cors
  - name: rest-v1
    url: http://${stackName}-rest:3000/
    routes:
      - name: rest-v1-all
        strip_path: true
        paths:
          - /rest/v1/
    plugins:
      - name: cors
  - name: storage-v1
    url: http://${stackName}-storage:5000/
    routes:
      - name: storage-v1-all
        strip_path: true
        paths:
          - /storage/v1/
    plugins:
      - name: cors
`;
}

function buildComposeYml(stackName, kongPort, pgPort, kongYmlPath) {
  return `services:
  db:
    image: public.ecr.aws/supabase/postgres:17.6.1.095
    container_name: ${stackName}-db
    ports:
      - "127.0.0.1:${pgPort}:5432"
    environment:
      POSTGRES_PASSWORD: postgres
      POSTGRES_DB: postgres
    volumes:
      - ${stackName}_db:/var/lib/postgresql/data
  rest:
    image: public.ecr.aws/supabase/postgrest:v14.7
    container_name: ${stackName}-rest
    depends_on:
      - db
    environment:
      PGRST_DB_URI: postgresql://authenticator:postgres@db:5432/postgres
      PGRST_DB_SCHEMAS: public,storage,graphql_public
      PGRST_DB_ANON_ROLE: anon
      PGRST_JWT_SECRET: ${JWT_SECRET}
  auth:
    image: public.ecr.aws/supabase/gotrue:v2.188.1
    container_name: ${stackName}-auth
    depends_on:
      - db
    environment:
      GOTRUE_API_HOST: 0.0.0.0
      GOTRUE_API_PORT: "9999"
      API_EXTERNAL_URL: http://127.0.0.1:${kongPort}
      GOTRUE_DB_DRIVER: postgres
      GOTRUE_DB_DATABASE_URL: postgresql://supabase_auth_admin:postgres@db:5432/postgres
      GOTRUE_SITE_URL: http://127.0.0.1:3000
      GOTRUE_URI_ALLOW_LIST: "*"
      GOTRUE_DISABLE_SIGNUP: "false"
      GOTRUE_JWT_ADMIN_ROLES: service_role
      GOTRUE_JWT_AUD: authenticated
      GOTRUE_JWT_DEFAULT_GROUP_NAME: authenticated
      GOTRUE_JWT_EXP: "3600"
      GOTRUE_JWT_SECRET: ${JWT_SECRET}
      GOTRUE_EXTERNAL_EMAIL_ENABLED: "true"
      GOTRUE_MAILER_AUTOCONFIRM: "true"
  storage:
    image: public.ecr.aws/supabase/storage-api:v1.44.11
    container_name: ${stackName}-storage
    depends_on:
      - db
      - rest
    environment:
      ANON_KEY: ${ANON_KEY}
      SERVICE_KEY: ${SERVICE_KEY}
      POSTGREST_URL: http://rest:3000
      PGRST_JWT_SECRET: ${JWT_SECRET}
      DATABASE_URL: postgresql://supabase_storage_admin:postgres@db:5432/postgres
      FILE_SIZE_LIMIT: "52428800"
      STORAGE_BACKEND: file
      FILE_STORAGE_BACKEND_PATH: /mnt
      TENANT_ID: stub
      REGION: local
      GLOBAL_S3_BUCKET: stub
    volumes:
      - ${stackName}_storage:/mnt
  kong:
    image: public.ecr.aws/supabase/kong:2.8.1
    container_name: ${stackName}-kong
    depends_on:
      - auth
      - rest
      - storage
    ports:
      - "127.0.0.1:${kongPort}:8000"
    environment:
      KONG_DATABASE: "off"
      KONG_DECLARATIVE_CONFIG: /home/kong/kong.yml
      KONG_DNS_ORDER: LAST,A,CNAME
      KONG_PLUGINS: request-transformer,cors
    volumes:
      - ${kongYmlPath}:/home/kong/kong.yml:ro
volumes:
  ${stackName}_db:
  ${stackName}_storage:
`;
}

async function startStack(workRoot, stackName, kongPort, pgPort) {
  const dir = path.join(workRoot, stackName);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const kongPath = path.join(dir, 'kong.yml');
  const composePath = path.join(dir, 'docker-compose.yml');
  fs.writeFileSync(kongPath, buildKongYml(stackName));
  fs.writeFileSync(composePath, buildComposeYml(stackName, kongPort, pgPort, kongPath));

  sh('docker', ['compose', '-p', stackName, '-f', composePath, 'up', '-d', 'db']);
  const dbUrl = `postgresql://postgres:postgres@127.0.0.1:${pgPort}/postgres`;
  const apiUrl = `http://127.0.0.1:${kongPort}`;
  await waitForPg(dbUrl);
  // Asegurar contraseñas de roles internos para GoTrue/PostgREST/Storage en stack desechable
  sh('docker', [
    'exec',
    '-e',
    'PGPASSWORD=postgres',
    `${stackName}-db`,
    'psql',
    '-U',
    'supabase_admin',
    '-d',
    'postgres',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    "ALTER ROLE postgres WITH PASSWORD 'postgres'; ALTER ROLE authenticator WITH PASSWORD 'postgres'; ALTER ROLE supabase_auth_admin WITH PASSWORD 'postgres'; ALTER ROLE supabase_storage_admin WITH PASSWORD 'postgres';"
  ]);
  sh('docker', ['compose', '-p', stackName, '-f', composePath, 'up', '-d']);
  await waitForHttp(`${apiUrl}/auth/v1/health`);
  await waitForHttp(`${apiUrl}/rest/v1/`);
  await waitForHttp(`${apiUrl}/storage/v1/status`);
  return { dir, composePath, dbUrl, apiUrl };
}

function stopStack(stackName, composePath) {
  try {
    sh('docker', ['compose', '-p', stackName, '-f', composePath, 'down', '-v', '--remove-orphans']);
  } catch {
    // ignore cleanup error
  }
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jbs-mision01-e2e-'));
  const backupOutDir = path.join(tmpRoot, 'backups');
  const restoreWorkDir = path.join(tmpRoot, 'restore-work');
  const secretsDir = path.join(tmpRoot, 'secrets');
  fs.mkdirSync(backupOutDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(restoreWorkDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(secretsDir, { recursive: true, mode: 0o700 });

  const keyFile = path.join(secretsDir, 'qa-backup.key');
  const serviceKeyFile = path.join(secretsDir, 'qa-service.key');
  fs.writeFileSync(keyFile, 'jbs-qa-encryption-key-2026-secure\n', { mode: 0o600 });
  fs.writeFileSync(serviceKeyFile, `${SERVICE_KEY}\n`, { mode: 0o600 });

  let src = null;
  let dst = null;

  try {
    console.log('[E2E] 1. Levantando entornos locales desechables jbs-qa-src y jbs-qa-dst...');
    src = await startStack(tmpRoot, 'jbs-qa-src', 57421, 57422);
    dst = await startStack(tmpRoot, 'jbs-qa-dst', 57521, 57522);

    console.log('[E2E] 2. Inicializando esquema y datos ficticios en jbs-qa-src...');
    const fixtureSqlPath = path.join(tmpRoot, 'seed_src.sql');
    fs.writeFileSync(
      fixtureSqlPath,
      `
      CREATE TABLE public.categories (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL
      );
      CREATE TABLE public.products (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        sku TEXT NOT NULL,
        name TEXT NOT NULL,
        "sellingPrice" NUMERIC(10,2) NOT NULL,
        "costPrice" NUMERIC(10,2) NOT NULL DEFAULT 0,
        stock INT NOT NULL DEFAULT 0,
        "categoryId" UUID REFERENCES public.categories(id),
        "isHidden" BOOLEAN DEFAULT false,
        created_at TIMESTAMPTZ DEFAULT now()
      );
      CREATE SEQUENCE public.orders_order_number_seq START 100;
      CREATE TABLE public.orders (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        order_number BIGINT NOT NULL DEFAULT nextval('public.orders_order_number_seq'),
        "customerName" TEXT NOT NULL,
        total NUMERIC(10,2) NOT NULL
      );
      CREATE TABLE public.profiles (
        id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        full_name TEXT
      );

      ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

      CREATE POLICY "Public categories" ON public.categories FOR SELECT TO anon, authenticated USING (true);
      CREATE POLICY "Own profile" ON public.profiles FOR SELECT TO authenticated USING (auth.uid() = id);
      REVOKE SELECT ON public.orders FROM anon;
      REVOKE SELECT ON public.profiles FROM anon;
      REVOKE SELECT ON public.products FROM anon;

      CREATE OR REPLACE VIEW public.products_public AS
      SELECT id, sku, name, "sellingPrice", stock, "categoryId", created_at
      FROM public.products WHERE COALESCE("isHidden", false) = false;
      GRANT SELECT ON public.products_public TO anon, authenticated;

      CREATE OR REPLACE FUNCTION public.handle_new_user()
      RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN
        INSERT INTO public.profiles (id, email, full_name)
        VALUES (NEW.id, COALESCE(NEW.email, ''), COALESCE(NEW.raw_user_meta_data->>'full_name', 'Cliente QA'))
        ON CONFLICT (id) DO NOTHING;
        RETURN NEW;
      END;
      $$;

      CREATE TRIGGER on_auth_user_created
      AFTER INSERT ON auth.users
      FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

      INSERT INTO public.categories (id, name) VALUES
        ('11111111-1111-4111-a111-111111111111', 'Juguetes QA');
      INSERT INTO public.products (id, sku, name, "sellingPrice", "costPrice", stock, "categoryId") VALUES
        ('22222222-2222-4222-a222-222222222222', 'QA-001', 'Sonajero Ficticio QA', 250.00, 120.00, 5, '11111111-1111-4111-a111-111111111111');
      INSERT INTO public.orders ("customerName", total) VALUES ('Cliente Ficticio', 250.00);
      `
    );
    runPsqlFile(src.dbUrl, fixtureSqlPath);

    // Crear usuario ficticio vía GoTrue (dispara on_auth_user_created)
    const signupRes = await fetch(`${src.apiUrl}/auth/v1/signup`, {
      method: 'POST',
      headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'qa-cliente@example.invalid',
        password: 'QaPassword2026!',
        data: { full_name: 'Usuario QA Ficticio' }
      })
    });
    assert.equal(signupRes.status, 200, 'Signup ficticio en src debe responder 200');

    // Crear bucket público (product-images) y bucket privado (private-qa-docs) con archivos ficticios
    for (const bucket of [
      { id: 'product-images', name: 'product-images', public: true },
      { id: 'private-qa-docs', name: 'private-qa-docs', public: false }
    ]) {
      const bRes = await fetch(`${src.apiUrl}/storage/v1/bucket`, {
        method: 'POST',
        headers: {
          apikey: SERVICE_KEY,
          Authorization: `Bearer ${SERVICE_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(bucket)
      });
      assert.ok(bRes.ok, `Crear bucket ${bucket.id} debe funcionar`);
    }

    const imgBytes = Buffer.from('89504e470d0a1a0a0000000d49484452-ficticio-png-qa', 'utf8');
    const privBytes = Buffer.from('documento-privado-ficticio-qa-12345', 'utf8');

    const up1 = await fetch(`${src.apiUrl}/storage/v1/object/product-images/catalogo/sonajero.png`, {
      method: 'POST',
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        'Content-Type': 'image/png'
      },
      body: imgBytes
    });
    assert.ok(up1.ok, 'Upload imagen pública ficticia');

    const up2 = await fetch(`${src.apiUrl}/storage/v1/object/private-qa-docs/facturas/nota-qa.txt`, {
      method: 'POST',
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        'Content-Type': 'text/plain'
      },
      body: privBytes
    });
    assert.ok(up2.ok, 'Upload archivo privado ficticio');

    console.log('[E2E] 3. Probando trabajo programado y bloqueo de ejecución simultánea...');
    process.env.JBS_ENV = 'qa';
    process.env.JBS_BACKUP_SCHEDULE_ENABLED = 'true';

    const p1 = runScheduledBackup({
      projectRef: 'jbs-qa-src',
      dbUrl: src.dbUrl,
      storageUrl: src.apiUrl,
      outDir: backupOutDir,
      keyFile,
      serviceKeyFile,
      holdLockMs: 600
    });
    await new Promise((r) => setTimeout(r, 150));
    await assert.rejects(
      () =>
        runScheduledBackup({
          projectRef: 'jbs-qa-src',
          dbUrl: src.dbUrl,
          storageUrl: src.apiUrl,
          outDir: backupOutDir,
          keyFile,
          serviceKeyFile
        }),
      /Ejecución simultánea bloqueada/
    );
    const schedResult = await p1;
    assert.equal(schedResult.status, 'OK');
    const archivePath = schedResult.result.archivePath;
    console.log(`[E2E]    Respaldo programado completado en ${schedResult.result.metaSummary.durationMs}ms`);

    console.log('[E2E] 4. Probando detección de cambios durante captura (sin dejar copia parcial)...');
    const beforeFiles = fs.readdirSync(backupOutDir).length;
    await assert.rejects(
      () =>
        runBackup({
          projectRef: 'jbs-qa-src',
          dbUrl: src.dbUrl,
          storageUrl: src.apiUrl,
          outDir: backupOutDir,
          keyFile,
          serviceKeyFile,
          simulateMidCaptureChangeHook: () => {
            runPsql(
              src.dbUrl,
              `INSERT INTO public.orders ("customerName", total) VALUES ('Cambio Concurrente', 99.00);`
            );
          }
        }),
      /cambió entre la captura SQL y la captura de Storage/
    );
    const afterFiles = fs.readdirSync(backupOutDir).length;
    assert.equal(afterFiles, beforeFiles, 'No debe quedar ninguna copia parcial tras fallo');

    // Tomar nuevo respaldo limpio después de la inserción concurrente
    const cleanBackup = await runBackup({
      projectRef: 'jbs-qa-src',
      dbUrl: src.dbUrl,
      storageUrl: src.apiUrl,
      outDir: backupOutDir,
      keyFile,
      serviceKeyFile
    });

    console.log('[E2E] 5. Probando rechazo al restaurar en base NO vacía...');
    await assert.rejects(
      () =>
        runRestore({
          projectRef: 'jbs-qa-src',
          dbUrl: src.dbUrl,
          storageUrl: src.apiUrl,
          archivePath: cleanBackup.archivePath,
          workDir: restoreWorkDir,
          keyFile,
          serviceKeyFile
        }),
      /Base de datos destino no vacía/
    );

    console.log('[E2E] 6. Restaurando en segundo entorno vacío jbs-qa-dst...');
    const restoreRes = await runRestore({
      projectRef: 'jbs-qa-dst',
      dbUrl: dst.dbUrl,
      storageUrl: dst.apiUrl,
      archivePath: cleanBackup.archivePath,
      workDir: restoreWorkDir,
      keyFile,
      serviceKeyFile
    });
    assert.equal(restoreRes.status, 'RESTORED');
    console.log(`[E2E]    Restauración completada en ${restoreRes.durationMs}ms`);

    console.log('[E2E] 7. Reiniciando contenedor Storage de destino y verificando persistencia...');
    sh('docker', ['restart', 'jbs-qa-dst-storage']);
    await waitForHttp(`${dst.apiUrl}/storage/v1/status`);

    // Contrastar conteos y secuencias entre src y dst
    const srcSnap = collectDatabaseSnapshot(src.dbUrl);
    const dstSnap = collectDatabaseSnapshot(dst.dbUrl);
    assert.deepEqual(dstSnap.counts, srcSnap.counts, 'Conteos por tabla deben coincidir');
    assert.deepEqual(dstSnap.sequences, srcSnap.sequences, 'Secuencias deben coincidir');
    assert.deepEqual(dstSnap.rlsEnabled, srcSnap.rlsEnabled, 'Políticas RLS habilitadas deben coincidir');

    // Verificar permisos en destino
    const permsOk = runPsql(
      dst.dbUrl,
      `SELECT (NOT has_table_privilege('anon','public.orders','SELECT'))
          AND (NOT has_table_privilege('anon','public.products','SELECT'))
          AND has_table_privilege('anon','public.products_public','SELECT');`
    );
    assert.equal(permsOk, 't', 'Permisos en destino deben conservarse');

    // Verificar login ficticio en destino
    const loginRes = await fetch(`${dst.apiUrl}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'qa-cliente@example.invalid', password: 'QaPassword2026!' })
    });
    assert.equal(loginRes.status, 200, 'Login de usuario ficticio en destino debe funcionar');

    // Verificar catálogo público en destino
    const catRes = await fetch(`${dst.apiUrl}/rest/v1/products_public?select=*`, {
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` }
    });
    assert.equal(catRes.status, 200);
    const catJson = await catRes.json();
    assert.equal(catJson.length, 1);
    assert.equal(catJson[0].sku, 'QA-001');

    // Verificar lectura de imagen pública y objeto privado en destino tras reinicio
    const pubImgRes = await fetch(`${dst.apiUrl}/storage/v1/object/public/product-images/catalogo/sonajero.png`);
    assert.equal(pubImgRes.status, 200);
    const pubImgBuf = Buffer.from(await pubImgRes.arrayBuffer());
    assert.equal(
      crypto.createHash('sha256').update(pubImgBuf).digest('hex'),
      crypto.createHash('sha256').update(imgBytes).digest('hex')
    );

    const privAnonRes = await fetch(`${dst.apiUrl}/storage/v1/object/public/private-qa-docs/facturas/nota-qa.txt`);
    assert.notEqual(privAnonRes.status, 200, 'Bucket privado no debe ser público');

    const privAuthRes = await fetch(`${dst.apiUrl}/storage/v1/object/private-qa-docs/facturas/nota-qa.txt`, {
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` }
    });
    assert.equal(privAuthRes.status, 200);
    const privAuthBuf = Buffer.from(await privAuthRes.arrayBuffer());
    assert.equal(
      crypto.createHash('sha256').update(privAuthBuf).digest('hex'),
      crypto.createHash('sha256').update(privBytes).digest('hex')
    );

    console.log('[E2E] 8. Probando 3 ensayos de fallo (alteración, archivo omitido y clave incorrecta)...');
    // Ensayo A: copia alterada (sin sidecar para probar descifrado/SHA interno, y con sidecar)
    const tamperedPath = path.join(tmpRoot, 'tampered.tar.gz.enc');
    const encBytes = fs.readFileSync(cleanBackup.archivePath);
    encBytes[encBytes.length - 10] ^= 0xff;
    fs.writeFileSync(tamperedPath, encBytes);
    await assert.rejects(
      () =>
        runRestore({
          projectRef: 'jbs-qa-dst',
          dbUrl: dst.dbUrl,
          storageUrl: dst.apiUrl,
          archivePath: tamperedPath,
          workDir: restoreWorkDir,
          keyFile,
          serviceKeyFile
        }),
      /Error al descifrar|corrupto/
    );

    // Ensayo B: omitir un archivo del respaldo y re-cifrar
    const missingStage = path.join(tmpRoot, 'missing-stage');
    const missingTar = path.join(tmpRoot, 'missing.tar');
    const missingTarGz = path.join(tmpRoot, 'missing.tar.gz');
    const missingEnc = path.join(tmpRoot, 'missing.tar.gz.enc');
    fs.mkdirSync(missingStage, { recursive: true, mode: 0o700 });
    decryptFile(cleanBackup.archivePath, missingTar, fs.readFileSync(keyFile, 'utf8').trim());
    sh('tar', ['-xzf', missingTar, '-C', missingStage]);
    fs.rmSync(path.join(missingStage, 'storage_files', 'private-qa-docs', 'facturas', 'nota-qa.txt'));
    sh('tar', ['-czf', missingTarGz, '-C', missingStage, '.']);
    encryptFile(missingTarGz, missingEnc, fs.readFileSync(keyFile, 'utf8').trim());
    await assert.rejects(
      () =>
        runRestore({
          projectRef: 'jbs-qa-dst',
          dbUrl: dst.dbUrl,
          storageUrl: dst.apiUrl,
          archivePath: missingEnc,
          workDir: restoreWorkDir,
          keyFile,
          serviceKeyFile
        }),
      /Archivo de Storage faltante/
    );

    // Ensayo C: clave incorrecta
    const wrongKeyFile = path.join(secretsDir, 'wrong.key');
    fs.writeFileSync(wrongKeyFile, 'clave-completamente-erronea-999\n', { mode: 0o600 });
    await assert.rejects(
      () =>
        runRestore({
          projectRef: 'jbs-qa-dst',
          dbUrl: dst.dbUrl,
          storageUrl: dst.apiUrl,
          archivePath: cleanBackup.archivePath,
          workDir: restoreWorkDir,
          keyFile: wrongKeyFile,
          serviceKeyFile
        }),
      /clave incorrecta/
    );

    // Simular rotación sobre backups generados sin eliminar archivos
    const metas = fs
      .readdirSync(backupOutDir)
      .filter((f) => f.endsWith('.meta.json'))
      .map((f) => {
        const parsed = JSON.parse(fs.readFileSync(path.join(backupOutDir, f), 'utf8'));
        return { archive: parsed.archive, timestamp: parsed.timestamps.utc };
      });
    const sim = simulateRetentionRotation(metas, { daily: 7, weekly: 4 });
    assert.equal(sim.deletedCount, 0);

    console.log('[E2E] ✅ TODOS LOS ESCENARIOS DE ACEPTACIÓN APROBADOS.');
  } finally {
    if (src) stopStack('jbs-qa-src', src.composePath);
    if (dst) stopStack('jbs-qa-dst', dst.composePath);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[E2E] ❌ FALLÓ:', err);
  process.exit(1);
});
