import { applyMigrations } from './migration-runner.ts';
import { pathToFileURL } from 'node:url';
import { openDatabasePool, PrivateDatabaseStartupError } from './database-connection.ts';
import type { Pool } from 'pg';
import { sampleRecordKey } from './db.ts';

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

export async function seed(pool: Pool) {
  await pool.query(`
    INSERT INTO public.synthetic_records (key, label) VALUES ($1, $2)
    ON CONFLICT (key) DO NOTHING
  `, [sampleRecordKey, 'Sample return']);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const action = process.argv[2];
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString || (action !== 'migrate' && action !== 'seed')) {
    console.error('Set DATABASE_URL and choose migrate or seed.');
    process.exitCode = 1;
  } else {
    let connection: Awaited<ReturnType<typeof openDatabasePool>> | undefined;
    try {
      connection = await openDatabasePool(connectionString, process.env.CLOUD_SQL_INSTANCE, 'migrator', {
        connectionTimeoutMillis: 2_000,
      });
      await (action === 'migrate' ? migrate(connection.pool) : seed(connection.pool));
    } catch (error) {
      if (error instanceof PrivateDatabaseStartupError) {
        process.stderr.write(`Database ${action} startup failed (${error.message}).\n`, () => process.exit(1));
      } else {
        console.error(`Database ${action} failed.`);
        process.exitCode = 1;
      }
    } finally {
      await connection?.close();
    }
  }
}
