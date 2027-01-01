import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const DOCKER_PG_IMAGE = process.env.JBS_PG_DOCKER_IMAGE || 'public.ecr.aws/supabase/postgres:17.6.1.095';

function runCommand(cmd, args, { env = process.env } = {}) {
  const res = spawnSync(cmd, args, { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (res.status !== 0) {
    const errText = (res.stderr || res.stdout || '').trim();
    throw new Error(`[PG] Error ejecutando ${cmd}: ${errText}`);
  }
  return res.stdout || '';
}

export function runPsql(dbUrl, sql, { tuplesOnly = true } = {}) {
  const args = ['-X', '-v', 'ON_ERROR_STOP=1'];
  if (tuplesOnly) args.push('-t', '-A');
  args.push('-d', dbUrl, '-c', sql);
  return runCommand('psql', args).trim();
}

export function runPsqlFile(dbUrl, filePath) {
  return runCommand('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-d', dbUrl, '-f', filePath]);
}

function getLocalPgDumpMajor() {
  const out = runCommand('pg_dump', ['--version']);
  const match = out.match(/(\d+)\./);
  return match ? Number(match[1]) : 0;
}

function getServerMajor(dbUrl) {
  const num = Number(runPsql(dbUrl, 'SHOW server_version_num;'));
  return Math.floor(num / 10000);
}

function toDockerHostUrl(dbUrl) {
  const parsed = new URL(dbUrl);
  if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1') {
    parsed.hostname = 'host.docker.internal';
  }
  return parsed.toString();
}

function runPgDumpTool(tool, dbUrl, args, stagingDir, outputFileName) {
  const localMajor = getLocalPgDumpMajor();
  const serverMajor = getServerMajor(dbUrl);
  const outPath = path.join(stagingDir, outputFileName);

  if (localMajor >= serverMajor) {
    runCommand(tool, [...args, '-d', dbUrl, '-f', outPath]);
    return outPath;
  }

  const dockerUrl = toDockerHostUrl(dbUrl);
  const containerOut = `/work/${outputFileName}`;
  const dockerArgs = [
    'run',
    '--rm',
    '--add-host=host.docker.internal:host-gateway',
    '-v',
    `${stagingDir}:/work`,
    DOCKER_PG_IMAGE,
    tool,
    ...args,
    ...(tool === 'pg_dumpall' ? [`--dbname=${dockerUrl}`] : ['-d', dockerUrl]),
    '-f',
    containerOut
  ];
  runCommand('docker', dockerArgs);
  return outPath;
}

/**
 * Normaliza roles.sql (sin contraseñas) para que sea idempotente al restaurar sobre Supabase Postgres.
 */
function sanitizeRolesSql(rawSql) {
  const lines = rawSql.split('\n');
  const out = [
    '-- Roles sin contraseñas (idempotente para restauración en Supabase local)',
    'DO $$ BEGIN'
  ];
  const createOrAlterRe = /^(CREATE|ALTER)\s+ROLE\s+("?[^"\s;]+"?)(.*)$/i;
  const grantRoleRe = /^(GRANT\s+.*;)$/i;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('--')) continue;
    // Nunca incluir contraseñas aunque pg_dumpall --no-role-passwords ya las omita
    if (/\bPASSWORD\b/i.test(trimmed)) continue;

    const m = trimmed.match(createOrAlterRe);
    if (m) {
      const stmt = trimmed.endsWith(';') ? trimmed : `${trimmed};`;
      const escaped = stmt.replace(/'/g, "''");
      out.push(`  BEGIN EXECUTE '${escaped}'; EXCEPTION WHEN duplicate_object OR insufficient_privilege THEN NULL; END;`);
      continue;
    }
    if (grantRoleRe.test(trimmed)) {
      const escaped = trimmed.replace(/'/g, "''");
      out.push(`  BEGIN EXECUTE '${escaped}'; EXCEPTION WHEN duplicate_object OR insufficient_privilege THEN NULL; END;`);
    }
  }
  out.push('END $$;');
  return `${out.join('\n')}\n`;
}

/**
 * Toma una huella de conteos de tablas y secuencias para detectar cambios durante la captura.
 */
export function collectDatabaseSnapshot(dbUrl) {
  const tablesRaw = runPsql(
    dbUrl,
    `SELECT table_schema || '.' || table_name
     FROM information_schema.tables
     WHERE table_type = 'BASE TABLE'
       AND (
         table_schema = 'public'
         OR (table_schema = 'auth' AND table_name IN ('users', 'identities', 'mfa_factors'))
         OR (table_schema = 'storage' AND table_name IN ('buckets', 'objects'))
       )
     ORDER BY 1;`
  );

  const tables = tablesRaw ? tablesRaw.split('\n').filter(Boolean) : [];
  const counts = {};
  for (const fullTable of tables) {
    const [schema, table] = fullTable.split('.');
    const q = `SELECT count(*)::bigint FROM "${schema}"."${table}";`;
    counts[fullTable] = Number(runPsql(dbUrl, q));
  }

  const seqRaw = runPsql(
    dbUrl,
    `SELECT sequencename, COALESCE(last_value, 0)::bigint
     FROM pg_sequences
     WHERE schemaname = 'public'
     ORDER BY sequencename;`
  );
  const sequences = {};
  if (seqRaw) {
    for (const row of seqRaw.split('\n').filter(Boolean)) {
      const [name, val] = row.split('|');
      sequences[`public.${name}`] = Number(val);
    }
  }

  const rlsRaw = runPsql(
    dbUrl,
    `SELECT c.relname, c.relrowsecurity
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
     ORDER BY c.relname;`
  );
  const rlsEnabled = {};
  if (rlsRaw) {
    for (const row of rlsRaw.split('\n').filter(Boolean)) {
      const [name, enabled] = row.split('|');
      rlsEnabled[`public.${name}`] = enabled === 't';
    }
  }

  return { counts, sequences, rlsEnabled };
}

/**
 * Verifica que la base de datos destino esté vacía antes de restaurar.
 */
export function assertEmptyTargetDatabase(dbUrl) {
  const publicTablesCount = Number(
    runPsql(
      dbUrl,
      `SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE';`
    )
  );
  if (publicTablesCount > 0) {
    throw new Error(
      `[GUARD] Base de datos destino no vacía: existen ${publicTablesCount} tabla(s) en el esquema public.`
    );
  }

  const authUsersCount = Number(runPsql(dbUrl, `SELECT count(*) FROM auth.users;`));
  if (authUsersCount > 0) {
    throw new Error(`[GUARD] Base de datos destino no vacía: existen ${authUsersCount} usuario(s) en auth.users.`);
  }

  const bucketsCount = Number(runPsql(dbUrl, `SELECT count(*) FROM storage.buckets;`));
  const objectsCount = Number(runPsql(dbUrl, `SELECT count(*) FROM storage.objects;`));
  if (bucketsCount > 0 || objectsCount > 0) {
    throw new Error(
      `[GUARD] Base de datos destino no vacía: storage contiene ${bucketsCount} bucket(s) y ${objectsCount} objeto(s).`
    );
  }
}

/**
 * Realiza el volcado completo y consistente de la base de datos en stagingDir.
 */
export function captureDatabase({ dbUrl, stagingDir }) {
  const preSnapshot = collectDatabaseSnapshot(dbUrl);

  const rawRolesPath = runPgDumpTool(
    'pg_dumpall',
    dbUrl,
    ['--globals-only', '--no-role-passwords'],
    stagingDir,
    'roles.raw.sql'
  );
  const sanitizedRoles = sanitizeRolesSql(fs.readFileSync(rawRolesPath, 'utf8'));
  const rolesPath = path.join(stagingDir, 'roles.sql');
  fs.writeFileSync(rolesPath, sanitizedRoles, { mode: 0o600 });
  fs.rmSync(rawRolesPath, { force: true });

  const schemaPublicPath = runPgDumpTool(
    'pg_dump',
    dbUrl,
    ['--schema=public', '--schema-only', '--no-owner'],
    stagingDir,
    'schema_public.sql'
  );

  // Capturar disparadores personalizados en auth.* (ej. on_auth_user_created)
  const authTriggersSql = runPsql(
    dbUrl,
    `SELECT pg_get_triggerdef(t.oid) || ';'
     FROM pg_trigger t
     JOIN pg_class c ON c.oid = t.tgrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE NOT t.tgisinternal
       AND n.nspname = 'auth'
     ORDER BY c.relname, t.tgname;`
  );
  const authTriggersPath = path.join(stagingDir, 'auth_triggers.sql');
  fs.writeFileSync(authTriggersPath, authTriggersSql ? `${authTriggersSql}\n` : '-- Sin triggers personalizados en auth\n', {
    mode: 0o600
  });

  // Capturar permisos exactos (GRANT/REVOKE) de tablas y vistas en public para anon/authenticated
  // evitando que ALTER DEFAULT PRIVILEGES del destino otorgue acceso indebido.
  const aclStatements = runPsql(
    dbUrl,
    `SELECT format(
       'REVOKE ALL ON TABLE %I.%I FROM anon, authenticated;',
       n.nspname, c.relname
     ) || COALESCE((
       SELECT string_agg(
         format(' GRANT %s ON TABLE %I.%I TO %I;', g.privilege_type, g.table_schema, g.table_name, g.grantee),
         ''
       )
       FROM information_schema.role_table_grants g
       WHERE g.table_schema = n.nspname
         AND g.table_name = c.relname
         AND g.grantee IN ('anon', 'authenticated')
     ), '')
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind IN ('r', 'v', 'm', 'p')
     ORDER BY c.relname;`
  );
  const publicAclPath = path.join(stagingDir, 'public_acl_sync.sql');
  fs.writeFileSync(publicAclPath, aclStatements ? `${aclStatements}\n` : '-- Sin relaciones en public\n', {
    mode: 0o600
  });

  const dataPublicPath = runPgDumpTool(
    'pg_dump',
    dbUrl,
    ['--schema=public', '--data-only'],
    stagingDir,
    'data_public.sql'
  );

  const dataAuthPath = runPgDumpTool(
    'pg_dump',
    dbUrl,
    [
      '--data-only',
      '--table=auth.users',
      '--table=auth.identities',
      '--table=auth.mfa_factors'
    ],
    stagingDir,
    'data_auth_compat.sql'
  );

  const dataStorageMetaPath = runPgDumpTool(
    'pg_dump',
    dbUrl,
    ['--data-only', '--table=storage.buckets', '--table=storage.objects'],
    stagingDir,
    'data_storage_meta.sql'
  );

  const postSnapshot = collectDatabaseSnapshot(dbUrl);

  // Detectar cambios ocurridos durante la captura
  const preJson = JSON.stringify(preSnapshot);
  const postJson = JSON.stringify(postSnapshot);
  if (preJson !== postJson) {
    throw new Error(
      '[CAPTURE] Se detectaron cambios en la base de datos durante la captura. Copia parcial abortada para evitar inconsistencias.'
    );
  }

  return {
    snapshot: postSnapshot,
    files: {
      roles: path.basename(rolesPath),
      schemaPublic: path.basename(schemaPublicPath),
      publicAclSync: path.basename(publicAclPath),
      authTriggers: path.basename(authTriggersPath),
      dataPublic: path.basename(dataPublicPath),
      dataAuth: path.basename(dataAuthPath),
      dataStorageMeta: path.basename(dataStorageMetaPath)
    }
  };
}

/**
 * Restaura roles, esquema, datos de aplicación, Auth compatible y metadatos de buckets.
 */
export function restoreDatabase({ dbUrl, extractDir, manifest }) {
  assertEmptyTargetDatabase(dbUrl);

  const dbFiles = manifest.database.files;
  runPsqlFile(dbUrl, path.join(extractDir, dbFiles.roles));

  const rawSchemaSql = fs.readFileSync(path.join(extractDir, dbFiles.schemaPublic), 'utf8');
  const safeSchemaSql = rawSchemaSql
    .replace(/^CREATE SCHEMA public;\s*$/gm, 'CREATE SCHEMA IF NOT EXISTS public;')
    .replace(
      /^(ALTER DEFAULT PRIVILEGES FOR ROLE (?:supabase_admin|supabase_auth_admin|supabase_storage_admin)[\s\S]*?;)/gm,
      (stmt) => {
        const escaped = stmt.replace(/'/g, "''");
        return `DO $$ BEGIN EXECUTE '${escaped}'; EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;`;
      }
    );
  const safeSchemaPath = path.join(extractDir, 'schema_public.safe.sql');
  fs.writeFileSync(safeSchemaPath, safeSchemaSql, { mode: 0o600 });
  runPsqlFile(dbUrl, safeSchemaPath);
  if (dbFiles.publicAclSync) {
    runPsqlFile(dbUrl, path.join(extractDir, dbFiles.publicAclSync));
  }

  runPsqlFile(dbUrl, path.join(extractDir, dbFiles.dataAuth));
  runPsqlFile(dbUrl, path.join(extractDir, dbFiles.dataPublic));
  // Aplicar triggers en auth.users DESPUÉS de cargar auth.users y public.profiles
  runPsqlFile(dbUrl, path.join(extractDir, dbFiles.authTriggers));

  // Restaurar solo storage.buckets desde SQL si storage_files se restaura por Storage API
  // Nota: data_storage_meta.sql contiene buckets y objects; filtramos solo buckets para evitar duplicar objects
  // al subir binarios por Storage API, o restauramos buckets y luego los objetos vía Storage API.
  const storageMetaSql = fs.readFileSync(path.join(extractDir, dbFiles.dataStorageMeta), 'utf8');
  const bucketsOnlySql = extractBucketsSqlOnly(storageMetaSql);
  const bucketsTmpPath = path.join(extractDir, 'buckets_only.sql');
  fs.writeFileSync(bucketsTmpPath, bucketsOnlySql, { mode: 0o600 });
  runPsqlFile(dbUrl, bucketsTmpPath);
}

function extractBucketsSqlOnly(storageMetaSql) {
  // Extrae líneas de cabecera/SET y bloque COPY/INSERT de storage.buckets sin storage.objects
  const lines = storageMetaSql.split('\n');
  const out = [];
  let inObjectsBlock = false;
  for (const line of lines) {
    if (/^COPY\s+storage\.objects\b/i.test(line)) {
      inObjectsBlock = true;
      continue;
    }
    if (inObjectsBlock) {
      if (line === '\\.') {
        inObjectsBlock = false;
      }
      continue;
    }
    if (/^INSERT\s+INTO\s+storage\.objects\b/i.test(line)) {
      continue;
    }
    out.push(line);
  }
  return `${out.join('\n')}\n`;
}
