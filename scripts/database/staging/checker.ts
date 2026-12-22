import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { DriverOptions } from '@google-cloud/cloud-sql-connector';
import { Client } from 'pg';
import { migrator, runtime, type parseLogins, type Login } from './passfile.ts';

type Scope = {
  reference: string;
  port: number;
  owner: string;
};
type Target = Scope & {
  databaseOid: number;
  ownerOid: number;
  migratorOid: number;
  runtimeOid: number;
};

type Progress = (phase: string) => void;
type Connection = {
  logins: ReturnType<typeof parseLogins>;
  stream?: DriverOptions['stream'];
};

function requireCheck(valid: boolean): asserts valid {
  if (!valid) throw new Error('Hold');
}

function approvedScope(input: Scope): Scope {
  const { reference, port, owner, ...extra } = input;
  requireCheck(Object.keys(extra).length === 0);
  requireCheck(typeof reference === 'string' && /^[a-f0-9]{32}$/.test(reference));
  requireCheck(Number.isInteger(port) && port > 0 && port <= 65535);
  requireCheck(typeof owner === 'string' && /^[a-z][a-z0-9_]{0,62}$/.test(owner));
  requireCheck(owner !== migrator && owner !== runtime);
  requireCheck(!/^(postgres$|pg_|cloudsql|principle_staff_|principle_staging_operator_)/.test(owner));
  return { reference, port, owner };
}

function approvedTarget(input: Target): Target {
  const { databaseOid, ownerOid, migratorOid, runtimeOid, ...scope } = input;
  const { reference, port, owner } = approvedScope(scope);
  const roles = [ownerOid, migratorOid, runtimeOid];
  requireCheck(new Set(roles).size === 3);
  requireCheck([databaseOid, ...roles].every(oid => Number.isInteger(oid) && oid > 0 && oid <= 0xffffffff));
  return { reference, port, owner, databaseOid, ownerOid, migratorOid, runtimeOid };
}

function requireSeparateRestore(source: Target, restore: Target) {
  requireCheck(restore.reference !== source.reference && restore.port !== source.port);
  requireCheck(source.owner === restore.owner && source.databaseOid === restore.databaseOid);
  requireCheck(source.ownerOid === restore.ownerOid && source.migratorOid === restore.migratorOid);
  requireCheck(source.runtimeOid === restore.runtimeOid);
}

async function transaction<T>(
  target: Scope, stream: Connection['stream'], login: Login, snapshot: string | null,
  read: (client: Client) => Promise<T>) {
  const { host, user } = login;
  let passwordRequested = false;
  const client = new Client({
    // Cloud SQL supplies its own authenticated TLS socket. The local CLI keeps its original transport.
    ...(stream ? { stream, ssl: false } : {}),
    host, port: target.port, database: 'principle_staging', user,
    password: () => {
      passwordRequested = true;
      return login.password;
    },
    application_name: 'staging-002-baseline', connectionTimeoutMillis: 5000,
    options: '-c default_transaction_read_only=on -c search_path=pg_catalog -c DateStyle=ISO,YMD',
    statement_timeout: 5000, lock_timeout: 1000, idle_in_transaction_session_timeout: 15000,
    query_timeout: 10000,
  });
  let disconnected = false;
  client.on('error', () => { disconnected = true; });
  try {
    await client.connect();
    requireCheck(passwordRequested);
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    if (snapshot !== null) {
      // SET TRANSACTION requires a literal. Accept only a server snapshot ID.
      requireCheck(typeof snapshot === 'string' && /^[0-9A-F]{8}-[0-9A-F]{8}-[0-9]+$/.test(snapshot));
      await client.query("SET TRANSACTION SNAPSHOT '" + snapshot + "'");
    }
    const value = await read(client);
    await client.query('ROLLBACK');
    requireCheck(!disconnected);
    return value;
  } finally {
    // Closing also aborts a failed transaction, including an exported snapshot.
    await client.end();
  }
}

async function readOnly<T>(
  target: Target, stream: Connection['stream'], login: Login, oid: number, snapshot: string | null,
  read: (client: Client) => Promise<T>) {
  return transaction(target, stream, login, snapshot, async client => {
    const identity = await client.query(`
      SELECT current_user = session_user AND current_user = $1::name AND current_user::regrole = $2::oid
        AND current_database() = 'principle_staging' AND d.oid = $3::oid AND d.datdba = $4::oid
        AND current_setting('server_version_num')::int BETWEEN 170000 AND 179999
        AND current_setting('transaction_read_only') = 'on' AS valid
      FROM pg_database d WHERE d.datname = current_database()`, [login.user, oid, target.databaseOid, target.ownerOid]);
    requireCheck(identity.rows[0]?.valid === true);
    return read(client);
  });
}

// Collect only the catalog IDs requested by the release runbook. A custodian
// reviews them independently before issuing a separate baseline approval.
async function collectIds(scope: Scope, stream: DriverOptions['stream'], owner: Login) {
  return transaction(scope, stream, owner, null, async client => {
    const { rows: [ids] } = await client.query(`
      SELECT oid AS "databaseOid", datdba AS "ownerOid",
             to_regrole('principle_staging_migrator')::oid AS "migratorOid",
             to_regrole('principle_staging_runtime')::oid AS "runtimeOid"
        FROM pg_database
       WHERE datname = current_database() AND datname = 'principle_staging'
         AND datdba = session_user::regrole AND current_user = session_user
         AND current_user = $1::name
         AND current_setting('server_version_num')::int BETWEEN 170000 AND 179999
         AND current_setting('transaction_read_only') = 'on'`, [scope.owner]);
    return approvedTarget({ ...scope, ...ids });
  });
}

async function checkCatalog(client: Client, target: Target, progress: Progress) {
  progress('owner and role bindings');
  const roles = await readFile(new URL('./roles.sql', import.meta.url), 'utf8');
  const { rows: [role] } = await client.query(roles, [target.ownerOid, target.migratorOid, target.runtimeOid]);
  requireCheck(role.owner === true && role.workloads === true && role.bindings === true && role.scope === true);
  requireCheck(typeof role.owner_createdb === 'boolean' && typeof role.owner_inherit === 'boolean');
  progress('pre-onboarding state');
  requireCheck(role.before_onboarding === true);
  progress('002 tables and privileges');
  const access = await readFile(new URL('./access.sql', import.meta.url), 'utf8');
  const { rows: [catalog] } = await client.query(access, [target.migratorOid, target.runtimeOid]);
  requireCheck(catalog.structure === true && catalog.permissions === true && catalog.defaults === true);
  return { createdb: role.owner_createdb, inherit: role.owner_inherit };
}

async function ledger(client: Client) {
  // A name is valid only when it matches both the stem and the reviewed SQL bytes.
  const names = await Promise.all(['001-synthetic-records', '002-readiness-bridge'].map(async stem => {
    const sql = new URL('../../../deploy/database/migrations/' + stem + '.sql', import.meta.url);
    return stem + '-' + createHash('sha256').update(await readFile(sql)).digest('hex');
  }));
  const { rows } = await client.query(`
    SELECT id, run_on::text AS applied, isfinite(run_on) AND
      name = CASE row_number() OVER (ORDER BY run_on, id)
        WHEN 1 THEN $1::text WHEN 2 THEN $2::text END AS matches
    FROM public.migration_history ORDER BY run_on, id LIMIT 3`, names);
  requireCheck(rows.length === 2 && rows[0].id > 0 && rows[1].id > rows[0].id);
  requireCheck(rows.every(row => row.matches === true));
  return rows.map((row, index) => [row.id, names[index], row.applied]);
}

async function sample(client: Client) {
  const { rows: [result] } = await client.query(`
    SELECT (SELECT count(*) = 1 AND min(version) = 1 FROM public.schema_migrations) AS ready,
      count(*) FILTER (WHERE key = 'sample-return' AND label = 'Sample return') = 1 AS seeded,
      count(*)::text AS total FROM public.synthetic_records`);
  requireCheck(result.ready === true && result.seeded === true);
  return result.total;
}

async function observe(target: Target, { logins, stream }: Connection, progress: Progress) {
  progress('owner connection and identity');
  return readOnly(target, stream, logins.owner, target.ownerOid, null, async owner => {
    const attributes = await checkCatalog(owner, target, progress);
    const { rows: [state] } = await owner.query('SELECT pg_export_snapshot() AS snapshot');
    progress('migration login and 002 ledger');
    const history = await readOnly(target, stream, logins.migrator, target.migratorOid, state.snapshot, ledger);
    progress('runtime login, readiness and sample');
    const count = await readOnly(target, stream, logins.runtime, target.runtimeOid, state.snapshot, sample);
    return { attributes, history, count };
  });
}

async function observeReceipt(source: Target, target: Target, connection: Connection, progress: Progress) {
  const observed = await observe(target, connection, progress);
  // Bind the receipt to the independently approved source, including all OIDs.
  const digest = createHash('sha256').update(JSON.stringify([source, observed])).digest('hex');
  return 'staging-002:' + digest + '\n';
}

export { approvedScope, approvedTarget, collectIds, observeReceipt, requireCheck, requireSeparateRestore };
export type { Scope, Target };
