import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { text } from 'node:stream/consumers';
import { Client } from 'pg';

const migrator = 'principle_staging_migrator';
const runtime = 'principle_staging_runtime';
type Target = {
  reference: string;
  port: number;
  owner: string;
  databaseOid: number;
  ownerOid: number;
  migratorOid: number;
  runtimeOid: number;
};

// Only fixed labels leave this process, even on configuration or database errors.
let phase = 'approved inputs';
function requireCheck(valid: boolean) {
  if (!valid) throw new Error('Hold');
}

function approvedTarget(input: string): Target {
  const { reference, port, owner, databaseOid, ownerOid, migratorOid, runtimeOid, ...extra } = JSON.parse(input);
  requireCheck(Object.keys(extra).length === 0);
  requireCheck(typeof reference === 'string' && /^[a-f0-9]{32}$/.test(reference));
  requireCheck(Number.isInteger(port) && port > 0 && port <= 65535);
  requireCheck(typeof owner === 'string' && /^[a-z][a-z0-9_]{0,62}$/.test(owner));
  requireCheck(owner !== migrator && owner !== runtime);
  requireCheck(!/^(postgres$|pg_|cloudsql|principle_staff_|principle_staging_operator_)/.test(owner));
  const roles = [ownerOid, migratorOid, runtimeOid];
  requireCheck(new Set(roles).size === 3);
  requireCheck([databaseOid, ...roles].every(oid => Number.isInteger(oid) && oid > 0 && oid <= 0xffffffff));
  return { reference, port, owner, databaseOid, ownerOid, migratorOid, runtimeOid };
}

function sameIdentities(source: Target, restore: Target) {
  return source.owner === restore.owner && source.databaseOid === restore.databaseOid
    && source.ownerOid === restore.ownerOid && source.migratorOid === restore.migratorOid
    && source.runtimeOid === restore.runtimeOid;
}

async function privateClientSettings() {
  const { PGHOST: host, PGPASSFILE: file } = process.env;
  if (!file || !isAbsolute(file) || !host) throw new Error('Missing private settings');
  requireCheck(host === '127.0.0.1' || isAbsolute(host));
  requireCheck(Object.keys(process.env).every(key => !key.startsWith('PG') || ['PGHOST', 'PGPASSFILE'].includes(key)));
  const info = await lstat(file);
  requireCheck(info.isFile() && info.uid === process.getuid?.() && (info.mode & 0o077) === 0);
  return host;
}

async function readOnly<T>(target: Target, user: string, oid: number, snapshot: string | null,
  read: (client: Client) => Promise<T>) {
  const client = new Client({
    host: await privateClientSettings(), port: target.port, database: 'principle_staging', user,
    application_name: 'staging-002-baseline', connectionTimeoutMillis: 5000,
    options: '-c default_transaction_read_only=on -c search_path=pg_catalog -c DateStyle=ISO,YMD',
    statement_timeout: 5000, lock_timeout: 1000, idle_in_transaction_session_timeout: 15000,
    query_timeout: 10000,
  });
  let disconnected = false;
  client.on('error', () => { disconnected = true; });
  try {
    await client.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    if (snapshot !== null) {
      // SET TRANSACTION requires a literal. Accept only a server snapshot ID.
      requireCheck(typeof snapshot === 'string' && /^[0-9A-F]{8}-[0-9A-F]{8}-[0-9]+$/.test(snapshot));
      await client.query("SET TRANSACTION SNAPSHOT '" + snapshot + "'");
    }
    const identity = await client.query(`
      SELECT current_user = session_user AND current_user = $1::name AND current_user::regrole = $2::oid
        AND current_database() = 'principle_staging' AND d.oid = $3::oid AND d.datdba = $4::oid
        AND current_setting('server_version_num')::int BETWEEN 170000 AND 179999
        AND current_setting('transaction_read_only') = 'on' AS valid
      FROM pg_database d WHERE d.datname = current_database()`, [user, oid, target.databaseOid, target.ownerOid]);
    requireCheck(identity.rows[0]?.valid === true);
    const value = await read(client);
    await client.query('ROLLBACK');
    requireCheck(!disconnected);
    return value;
  } finally {
    // Closing also aborts a failed transaction, including an exported snapshot.
    await client.end();
  }
}

async function checkCatalog(client: Client, target: Target) {
  phase = 'owner and role bindings';
  const roles = await readFile(new URL('./roles.sql', import.meta.url), 'utf8');
  const { rows: [role] } = await client.query(roles, [target.ownerOid, target.migratorOid, target.runtimeOid]);
  requireCheck(role.owner === true && role.workloads === true && role.bindings === true && role.scope === true);
  requireCheck(typeof role.owner_createdb === 'boolean' && typeof role.owner_inherit === 'boolean');
  phase = 'pre-onboarding state';
  requireCheck(role.before_onboarding === true);
  phase = '002 tables and privileges';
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

async function observe(target: Target) {
  phase = 'owner connection and identity';
  return readOnly(target, target.owner, target.ownerOid, null, async owner => {
    const attributes = await checkCatalog(owner, target);
    const { rows: [state] } = await owner.query('SELECT pg_export_snapshot() AS snapshot');
    phase = 'migration login and 002 ledger';
    const history = await readOnly(target, migrator, target.migratorOid, state.snapshot, ledger);
    phase = 'runtime login, readiness and sample';
    const count = await readOnly(target, runtime, target.runtimeOid, state.snapshot, sample);
    return { attributes, history, count };
  });
}

async function main() {
  const [mode, sourcePath, receiptPath] = process.argv.slice(2);
  const compare = mode === 'compare';
  requireCheck((compare && process.argv.length === 5) || (mode === 'capture' && process.argv.length === 3));
  const target = approvedTarget(await text(process.stdin));
  const source = compare ? approvedTarget(await readFile(sourcePath, 'utf8')) : target;
  const expected = compare ? await readFile(receiptPath, 'utf8') : null;
  if (expected !== null) {
    requireCheck(/^staging-002:[0-9a-f]{64}\n$/.test(expected));
    phase = 'separate target and approved identities';
    requireCheck(target.reference !== source.reference && target.port !== source.port && sameIdentities(source, target));
  }

  const observed = await observe(target);
  // Bind the receipt to the independently approved source, including all OIDs.
  const digest = createHash('sha256').update(JSON.stringify([source, observed])).digest('hex');
  const receipt = 'staging-002:' + digest + '\n';
  if (expected === null) return process.stdout.write(receipt);
  phase = 'source and restore comparison';
  requireCheck(expected === receipt);
  console.log('Staging 002 baseline matches. Independent restore review required.');
}

try {
  await main();
} catch {
  console.error('Staging 002 hold at ' + phase + '.');
  process.exitCode = 1;
}
