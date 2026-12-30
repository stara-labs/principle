import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import type { Pool, PoolClient } from 'pg';

type Database = Pool | PoolClient;
type Target = { valid: boolean; initialized: boolean; creating_schemas: boolean };
type Migration = { name: string; checksum: string; complete: boolean };

const directory = new URL('../prisma/migrations/', import.meta.url);

async function migrations() {
  const entries = await readdir(directory, { withFileTypes: true });
  const names = entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  if (!names.length) throw new Error('Missing Prisma migrations');
  return Promise.all(names.map(async name => {
    const sql = await readFile(new URL(name + '/migration.sql', directory));
    return { name, checksum: createHash('sha256').update(sql).digest('hex'), complete: true };
  }));
}

function checkFile(name: string) {
  return readFile(new URL('../checks/' + name, import.meta.url), 'utf8');
}

async function fingerprint(name: 'catalog' | 'grants') {
  const [query, json] = await Promise.all([checkFile(name + '.sql'), checkFile(name + '.json')]);
  const expected = JSON.parse(json) as Record<string, string>;
  return async (db: Database) => {
    const { rows: [actual] } = await db.query(query);
    requireState(isDeepStrictEqual(actual.catalog, expected));
  };
}

const [target, authority, history, verifyCatalog, verifyGrants, customerAccess, checks, readiness] = await Promise.all([
  checkFile('target.sql'), checkFile('migration-access.sql'), checkFile('history.sql'),
  fingerprint('catalog'), fingerprint('grants'),
  readFile(new URL('../../../apps/api/src/database/customer-access.sql', import.meta.url), 'utf8'),
  Promise.all(['runtime.sql', 'roles.sql', 'access.sql'].map(checkFile)),
  checkFile('readiness.sql'),
]);

function requireState(valid: boolean) {
  if (!valid) throw new Error('Unexpected migration state');
}

// Prisma handles ordering, execution, locking and history. Deploy does not
// reject edited applied files. Verify its ledger against the packaged bytes.
async function pendingMigrations(db: Database) {
  const [files, { rows: [state] }] = await Promise.all([
    migrations(), db.query<Target>(target),
  ]);
  requireState(state.valid);
  await db.query(authority);
  if (!state.initialized) return files;
  const { rows } = await db.query<Migration>(history);
  requireState(rows.length > 0 && isDeepStrictEqual(rows, files.slice(0, rows.length)));
  // A fresh install still has CREATE during its post-deploy checks and seed.
  // Never extend an existing ledger while bootstrap privileges remain.
  const pending = files.slice(rows.length);
  requireState(!state.creating_schemas || pending.length === 0);
  // An upgrade must start with the previous release's restricted baseline.
  // The catalog changes during deploy, so compare it only after Prisma exits.
  if (pending.length) await verifyPermissions(db);
  return pending;
}

async function verifyPermissions(db: Database) {
  await verifyGrants(db);
  await db.query(customerAccess);
  for (const check of checks) {
    const { rows: [state] } = await db.query(check);
    requireState(state.valid === true);
  }
}

async function verifySchema(db: Database) {
  requireState((await pendingMigrations(db)).length === 0);
  await verifyCatalog(db);
  await verifyPermissions(db);
  const { rows: [record] } = await db.query(readiness);
  requireState(record.valid === true);
}

export { pendingMigrations, verifySchema };
