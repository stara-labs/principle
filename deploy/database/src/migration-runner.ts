import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MigrationBuilder } from 'node-pg-migrate';
import type { Pool, PoolClient } from 'pg';

const directory = fileURLToPath(new URL('../migrations/', import.meta.url));
const manifest = [
  ['001-synthetic-records', '321f767d7b05f89247cf4a4a8267abb64dc08e6c0cab7477fda8045d9e6aab55'],
  ['002-readiness-bridge', '4d1a8d4bd3d7af201eb6589053654533dd2a733defd83d7d69f575ee309e05b8'],
] as const;

function requireState(valid: boolean) {
  if (!valid) throw new Error('Unexpected migration state');
}

async function loadSql() {
  const files = await readdir(directory, { withFileTypes: true });
  requireState(files.length === manifest.length);
  return Promise.all(manifest.map(async ([stem, digest]) => {
    const filename = stem + '.sql';
    requireState(files.some(file => file.isFile() && file.name === filename));
    const path = join(directory, filename);
    const bytes = await readFile(path);
    requireState(createHash('sha256').update(bytes).digest('hex') === digest);
    const sql = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const name = stem + '-' + digest;
    // Use the verified bytes, never a second file read. Our outer transaction
    // covers both the legacy lock and the runner's bookkeeping.
    return { id: name + '.sql', filePaths: [path], actions: {
      up(pgm: MigrationBuilder) {
        pgm.noTransaction();
        pgm.sql(sql);
      },
    } };
  }));
}

// The dedicated staging database has separate principals. Local Compose
// intentionally uses one owner and has no staging role contract.
async function verifyAccess(client: PoolClient, tracked: boolean) {
  const { rows: [context] } = await client.query(`
    SELECT current_database() = 'principle_staging' AS staging,
      current_user = 'principle_staging_migrator' AND current_user = session_user AS migrator`);
  if (!context.staging) return;
  requireState(context.migrator);
  const role = 'principle_staging_runtime';
  const { rows: [access] } = await client.query(`
    SELECT has_database_privilege($1::name, current_database(), 'CONNECT')
      AND has_schema_privilege($1::name, 'public', 'USAGE')
      AND NOT has_schema_privilege($1::name, 'public', 'CREATE')
      AND bool_and(has_table_privilege($1::name, t, 'SELECT')
        AND NOT has_table_privilege($1::name, t,
          'SELECT WITH GRANT OPTION, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN')
        AND NOT has_any_column_privilege($1::name, t,
          'SELECT WITH GRANT OPTION, INSERT, UPDATE, REFERENCES')) AS valid
    FROM (VALUES ('public.schema_migrations'), ('public.synthetic_records')) tables(t)`, [role]);
  requireState(access.valid);
  if (tracked) {
    const { rows: [history] } = await client.query(`
      SELECT NOT has_any_column_privilege($1::name, 'public.migration_history',
          'SELECT, INSERT, UPDATE, REFERENCES')
        AND NOT has_table_privilege($1::name, 'public.migration_history', 'DELETE, TRUNCATE, TRIGGER, MAINTAIN')
        AND NOT has_sequence_privilege($1::name, 'public.migration_history_id_seq', 'USAGE, SELECT, UPDATE')
        AS private`, [role]);
    requireState(history.private);
  }
}

// Check the dedicated public schema before allowing the library to create
// or repair anything. The legacy runner has no checksums, so an integer
// version alone cannot authorize adoption.
async function inspect(client: PoolClient) {
  const { rows } = await client.query(`
    SELECT c.relname, c.relkind = 'r' AND c.relpersistence = 'p'
      AND c.relowner = current_user::regrole AND NOT c.relrowsecurity
      AND NOT c.relhasrules AND NOT c.relispartition
      AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid = c.oid)
      AND NOT EXISTS (SELECT FROM pg_inherits WHERE c.oid IN (inhrelid, inhparent))
      AND (SELECT count(*) FROM pg_index WHERE indrelid = c.oid) = 1
      AND EXISTS (SELECT FROM pg_index WHERE indrelid = c.oid AND indisprimary AND indisvalid)
      AS ordinary,
      ARRAY(SELECT a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attidentity::text
        FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0
          AND a.attnotnull AND NOT a.attisdropped AND NOT a.atthasdef AND a.attgenerated = ''
          AND a.attcollation IN (0, 'pg_catalog.default'::regcollation) ORDER BY a.attnum) AS columns,
      c.relnatts,
      ARRAY(SELECT pg_get_constraintdef(oid) FROM pg_constraint
        WHERE conrelid = c.oid ORDER BY contype) AS constraints
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind NOT IN ('i','S')
    ORDER BY c.relname COLLATE "C"`);
  const sequences = await client.query(`SELECT relname FROM pg_class
    WHERE relnamespace = 'public'::regnamespace AND relkind = 'S'`);
  requireState(rows.length === 3
    ? sequences.rowCount === 1 && sequences.rows[0].relname === 'migration_history_id_seq'
    : sequences.rowCount === 0);
  if (!rows.length) return 'empty';
  const tracked = rows.length === 3;
  const expected = [
    ...(tracked ? [['migration_history', ['id:integer:a','name:text:','run_on:timestamp without time zone:'], ['PRIMARY KEY (id)']]] : []),
    ['schema_migrations', ['version:integer:'], [...(tracked ? ['CHECK ((version = 1))'] : []), 'PRIMARY KEY (version)']],
    ['synthetic_records', ['key:text:', 'label:text:'], ['PRIMARY KEY (key)']],
  ];
  requireState(rows.length === expected.length && rows.every((row, i) =>
    row.ordinary && row.relnatts === row.columns.length &&
    JSON.stringify([row.relname, row.columns, row.constraints]) === JSON.stringify(expected[i])));
  await verifyAccess(client, tracked);
  const versions = await client.query('SELECT version FROM public.schema_migrations');
  requireState(versions.rowCount === 1 && versions.rows[0].version === 1);
  return tracked ? 'tracked' : 'legacy';
}

async function checkHistory(client: PoolClient, complete: boolean) {
  const { rows } = await client.query(`SELECT id, name, isfinite(run_on) AND id > 0 AND
      NOT EXISTS (SELECT FROM aclexplode(coalesce(relacl, acldefault('r', relowner)))
        WHERE grantee <> relowner) AS valid
    FROM public.migration_history CROSS JOIN pg_class
    WHERE oid = 'public.migration_history'::regclass ORDER BY run_on, id`);
  // 001 and 002 always commit together. Future upgrades may start from a
  // shorter, verified prefix and must end at the exact packaged head.
  requireState(rows.length >= 2 && rows.length <= manifest.length);
  requireState(!complete || rows.length === manifest.length);
  requireState(rows.every((row, i) => row.valid && row.name === manifest[i].join('-')
    && (i === 0 || row.id > rows[i - 1].id)));
}

// Called only inside migrate() with the legacy transaction lock held.
async function applyMigrations(client: PoolClient) {
  const { runner } = await import('node-pg-migrate');
  const migrations = await loadSql();
  const state = await inspect(client);
  if (state === 'empty') {
    await client.query('CREATE TABLE public.schema_migrations (version integer PRIMARY KEY)');
  }
  if (state === 'tracked') {
    await checkHistory(client, false);
  } else {
    await client.query(`
      CREATE TABLE public.migration_history (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        name text NOT NULL, run_on timestamp NOT NULL
      );
      DO $$
      BEGIN
        IF to_regrole('principle_staging_runtime') IS NOT NULL THEN
          REVOKE ALL ON public.migration_history FROM principle_staging_runtime;
        END IF;
      END $$;`);
  }

  const options = {
    dbClient: client, dir: directory, direction: 'up' as const,
    migrationsSchema: 'public', migrationsTable: 'migration_history',
    migrationLoaderStrategies: [{ extensions: ['.sql'], loader: async () => migrations }],
    noLock: true, singleTransaction: false, checkOrder: true, log: () => {},
  };
  if (state === 'legacy') await runner({ ...options, fake: true, count: 1 });
  await runner(options);
  if (state === 'empty') await client.query('INSERT INTO public.schema_migrations VALUES (1)');
  requireState(await inspect(client) === 'tracked');
  await checkHistory(client, true);
}

export async function migrate(pool: Pool) {
  const client = await pool.connect();
  let discard = true;
  let connectionError: Error | undefined;
  const onClientError = (error: Error) => {
    connectionError ??= error;
  };
  client.on('error', onClientError);
  try {
    await client.query('BEGIN');
    try {
      // Serialize migration runners, including before the version table exists.
      await client.query('SELECT pg_advisory_xact_lock(1409017, 1)');
      await client.query('SET LOCAL search_path = pg_catalog');
      await applyMigrations(client);
      await client.query('COMMIT');
      if (connectionError) throw connectionError;
      discard = false;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
        discard = false;
      } catch {
        // Keep the original error and remove the connection with uncertain state.
      }
      throw error;
    }
  } finally {
    client.off('error', onClientError);
    client.release(discard || connectionError !== undefined);
  }
}
