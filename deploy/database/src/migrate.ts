import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Connector, IpAddressTypes } from '@google-cloud/cloud-sql-connector';
import pg from 'pg';
import { privateCredentials } from '../../../apps/api/src/database-connection.ts';
import { seed } from './seed-demo.ts';
import { pendingMigrations, verifySchema } from './verify.ts';

const lock = await readFile(new URL('../checks/lock.sql', import.meta.url), 'utf8');
const cli = fileURLToPath(import.meta.resolve('prisma/build/index.js'));

async function deploy(url: string) {
  // The CLI normally prints connection metadata. Keep both streams private.
  await promisify(execFile)(process.execPath, [cli, 'migrate', 'deploy'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env: { ...process.env, DATABASE_URL: url, CHECKPOINT_DISABLE: '1' },
    timeout: 120_000,
  });
}

async function run(action: string, url: string) {
  const pool = new pg.Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 5_000 });
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(lock);
      const pending = await pendingMigrations(client);
      if (action === 'status' && pending.length) {
        console.error('Pending Prisma migrations:', pending.map(file => file.name).join(', '));
        process.exitCode = 1;
        return;
      }
      if (action === 'migrate' && pending.length) await deploy(url);
      await verifySchema(client);
      if (action === 'seed') await seed(pool);
      console.log('Database %s complete.', action);
    } finally {
      // Destroy this read-only connection to release the transaction lock
      // even if the separate deployment process failed.
      client.release(true);
    }
  } finally {
    await pool.end();
  }
}

async function connect(action: string) {
  const { DATABASE_URL: url, CLOUD_SQL_INSTANCE: instance, CLOUD_RUN_JOB: job } = process.env;
  if (!url || (job && !instance)) throw new Error('Missing database configuration');
  if (instance === undefined) return run(action, url);

  // Prisma Migrate needs a PostgreSQL URL. Give it a job-private Unix socket
  // backed by the same authenticated private Cloud SQL transport as the API.
  privateCredentials(url, instance, 'migrator');
  const directory = await mkdtemp('/tmp/principle-');
  const connector = new Connector();
  try {
    await connector.startLocalProxy({
      instanceConnectionName: instance,
      ipType: IpAddressTypes.PRIVATE,
      listenOptions: { path: join(directory, '.s.PGSQL.5432') },
    });
    try {
      const socket = new URL(url);
      socket.searchParams.set('host', directory);
      await run(action, socket.href);
    } finally {
      connector.close();
    }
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
  } catch {
    console.error('Database %s failed.', action);
    process.exitCode = 1;
  }
}
