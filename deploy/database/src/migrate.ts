import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Connector } from '@google-cloud/cloud-sql-connector';
import type { Pool } from 'pg';
import { openDatabasePool, PrivateDatabaseStartupError } from '../../../apps/api/src/database-connection.ts';
import { seed } from './seed-demo.ts';
import { pendingMigrations, verifySchema } from './verify.ts';

const lock = await readFile(new URL('../checks/lock.sql', import.meta.url), 'utf8');
const cli = fileURLToPath(import.meta.resolve('prisma/build/index.js'));

async function deploy(url: string, signal: AbortSignal) {
  // The CLI normally prints connection metadata. Keep both streams private.
  await promisify(execFile)(process.execPath, [cli, 'migrate', 'deploy'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env: { ...process.env, DATABASE_URL: url, CHECKPOINT_DISABLE: '1' },
    timeout: 120_000,
    signal,
  });
}

async function checkOrDeploy(pool: Pool, url: string, action: string, guard: AbortController) {
  const client = await pool.connect();
  // The lock connection can fail while the Prisma subprocess is running,
  // when there is no pending pg query to receive the failure.
  const lost = () => guard.abort();
  client.on('error', lost);
  client.once('end', lost);
  try {
    await client.query('BEGIN');
    await client.query(lock);
    const pending = await pendingMigrations(client);
    guard.signal.throwIfAborted();
    if (action === 'status' && pending.length) {
      console.error('Pending Prisma migrations:', pending.map(file => file.name).join(', '));
      process.exitCode = 1;
      return;
    }
    if (action === 'migrate' && pending.length) await deploy(url, guard.signal);
    guard.signal.throwIfAborted();
    await verifySchema(client);
    const result = await client.query('COMMIT');
    if (result.command !== 'COMMIT') throw new Error('Unconfirmed migration lock');
  } finally {
    client.off('end', lost);
    client.release(true);
  }
}

function jobPool(url: string, instance: string | undefined, directory: string | undefined) {
  // Keep proxy setup, connector metadata and retried login inside the same
  // private startup deadline. Only Prisma Migrate needs a Unix socket URL.
  return openDatabasePool(url, instance, 'migrator', { max: 2, connectionTimeoutMillis: 5_000 }, () => {
    const connector = new Connector();
    return {
      async getOptions(options) {
        if (directory) {
          const path = join(directory, '.s.PGSQL.5432');
          await connector.startLocalProxy({ ...options, listenOptions: { path } });
        }
        return connector.getOptions(options);
      },
      close: () => connector.close(),
    };
  });
}

async function run(action: string, url: string, instance: string | undefined, directory: string | undefined) {
  const { pool, close } = await jobPool(url, instance, directory);
  const guard = new AbortController();
  pool.on('error', () => guard.abort());
  try {
    if (action === 'seed') {
      await seed(pool, lock, guard);
    } else {
      const target = new URL(url);
      if (directory) target.searchParams.set('host', directory);
      await checkOrDeploy(pool, target.href, action, guard);
    }
  } finally {
    await close();
  }
  guard.signal.throwIfAborted();
}

async function connect(action: string) {
  const { DATABASE_URL: url, CLOUD_SQL_INSTANCE: instance, CLOUD_RUN_JOB: job } = process.env;
  if (!url || (job && !instance)) throw new Error('Missing database configuration');
  if (!instance || action !== 'migrate') return run(action, url, instance, undefined);

  const directory = await mkdtemp('/tmp/principle-');
  try {
    await run(action, url, instance, directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const action = process.argv[2];
if (process.argv.length !== 3 || !['migrate', 'status', 'seed'].includes(action)) {
  console.error('Choose migrate, status or seed.');
  process.exitCode = 1;
} else {
  try {
    await connect(action);
    if (!process.exitCode) console.log('Database %s complete.', action);
  } catch (error) {
    if (error instanceof PrivateDatabaseStartupError) {
      // Pending SDK I/O can outlive the startup watchdog. Flush only the bounded diagnostic.
      process.stderr.write(`Database ${action} startup failed (${error.message}).\n`, () => process.exit(1));
    } else {
      console.error('Database %s failed.', action);
      process.exitCode = 1;
    }
  }
}
