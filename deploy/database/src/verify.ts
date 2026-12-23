import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import type { Pool, PoolClient } from 'pg';

type Database = Pool | PoolClient;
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

const [target, history, catalog, expected, checks] = await Promise.all([
  checkFile('target.sql'), checkFile('history.sql'), checkFile('catalog.sql'),
  checkFile('catalog.json').then(value => JSON.parse(value) as Record<string, string>),
  Promise.all(['runtime.sql', 'roles.sql', 'access.sql'].map(checkFile)),
]);

function requireState(valid: boolean) {
  if (!valid) throw new Error('Unexpected migration state');
}

// Prisma handles ordering, execution, locking and history. Deploy does not
// reject edited applied files. Verify its ledger against the packaged bytes.
async function pendingMigrations(db: Database) {
  const [files, { rows: [state] }] = await Promise.all([
    migrations(), db.query<{ valid: boolean; initialized: boolean }>(target),
  ]);
  requireState(state.valid);
  if (!state.initialized) return files;
  const { rows } = await db.query<Migration>(history);
  requireState(rows.length > 0 && isDeepStrictEqual(rows, files.slice(0, rows.length)));
  return files.slice(rows.length);
}

async function verifySchema(db: Database) {
  requireState((await pendingMigrations(db)).length === 0);
  const { rows: [actual] } = await db.query(catalog);
  requireState(isDeepStrictEqual(actual.catalog, expected));
  for (const check of checks) {
    const { rows: [state] } = await db.query(check);
    requireState(state.valid === true);
  }
}

export { pendingMigrations, verifySchema };
