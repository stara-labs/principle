import { checkAdminInvites } from './admin-invites.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import pg from 'pg';
import { migrate } from '../../../deploy/database/src/migration-runner.ts';
import { seed } from '../../../deploy/database/src/seed-demo.ts';
import { checkFirmAccess } from './firm-access.ts';
import { checkRecordSchema } from './record-schema.ts';
import { checkRetention } from './retention.ts';
import { checkProvisioning } from './provisioning.ts';
import { loopback } from '../../../apps/api/src/server.ts';
import { reserveLoopback } from '../fixtures/loopback.ts';
import { checkPrivateLogin, ciToleranceMs, expectJson, sharedDeadlineMs, unavailable, withApi } from '../fixtures/postgres/api.ts';
import { checkDisconnectedReads, checkPoolRecovery, checkSharedDeadline } from './postgres-deadlines.ts';

const run = promisify(execFile);
const fixtureDatabase = 'principle_integration';

async function dockerCommand(args: string[], env?: NodeJS.ProcessEnv) {
  const { stdout } = await run('docker', args, { timeout: 120_000, env });
  return stdout.trim();
}

async function localDocker() {
  const host = process.env.DOCKER_HOST;
  if (!process.env.DOCKER_CONTEXT && host) {
    assert.match(host, /^unix:\/\/\/[^\r\n]+$/, 'fixture requires a local Docker socket');
    return ['--host', host];
  }

  const context = process.env.DOCKER_CONTEXT || await dockerCommand(['context', 'show']);
  const endpoint = await dockerCommand(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}', context]);
  assert.match(endpoint, /^unix:\/\/\/[^\r\n]+$/, 'fixture requires a local Docker socket');
  return ['--context', context];
}

// Before the real migrations, exercise valid-looking rows from an incompatible
// schema through HTTP. The fixture owns these temporary definitions.
async function checkMismatchedReads(t: TestContext, pool: pg.Pool, origin: string) {
  await pool.query(`CREATE TABLE public.schema_migrations (version bigint PRIMARY KEY);
    INSERT INTO public.schema_migrations VALUES (1);
    CREATE TABLE public.synthetic_records (key text PRIMARY KEY, label text);
    INSERT INTO public.synthetic_records VALUES ('sample-return', NULL)`);
  try {
    await t.test('readiness rejects a string-valued ledger version', () =>
      expectJson(origin, '/health/ready', 503, unavailable));
    await pool.query('ALTER TABLE public.schema_migrations ALTER COLUMN version TYPE integer');
    await expectJson(origin, '/health/ready', 200, { status: 'ok' });
    await t.test('a present sample with a missing label is unavailable', () =>
      expectJson(origin, '/api/records/sample-return', 503, unavailable));
  } finally {
    await pool.query('DROP TABLE public.synthetic_records, public.schema_migrations');
  }
}

async function waitForPostgres(pool: pg.Pool) {
  const deadline = performance.now() + 20_000;
  while (true) {
    try {
      return await pool.query('SELECT current_database() AS database, current_setting(\'server_version_num\')::integer AS version');
    } catch (error) {
      if (performance.now() >= deadline) throw error;
      await delay(150);
    }
  }
}

for (const fault of ['rollback rejected', 'connection lost']) {
  test('failed migration with ' + fault, async t => {
    const migrationError = new Error('migration failed');
    const statements: string[] = [];
    const releases: boolean[] = [];
    const client = Object.assign(new EventEmitter(), {
      async query(sql: string) {
        statements.push(sql);
        if (sql === 'SET LOCAL search_path = pg_catalog') throw migrationError;
        if (sql === 'ROLLBACK') {
          if (fault === 'rollback rejected') throw new Error('rollback failed');
          client.emit('error', new Error('connection lost'));
        }
      },
      release(discard: boolean) { releases.push(discard); },
    });
    const pool = { connect: async () => client } as unknown as pg.Pool;
    const attempt = migrate(pool);
    await Promise.allSettled([attempt]);
    await t.test('preserves the original error', () => assert.rejects(attempt, (error: unknown) => error === migrationError));
    await t.test('rolls back after taking the migration lock', () => assert.deepEqual(statements, [
      'BEGIN',
      'SELECT pg_advisory_xact_lock(1409017, 1)',
      'SET LOCAL search_path = pg_catalog',
      'ROLLBACK',
    ]));
    await t.test('discards the client', () => assert.deepEqual(releases, [true]));
    await t.test('removes its error listener', () => assert.equal(client.listenerCount('error'), 0));
  });
}

async function checkEmptyAndSeededReads(t: TestContext, pool: pg.Pool, origin: string) {
  await expectJson(origin, '/health/ready', 503, unavailable);
  await expectJson(origin, '/api/records/sample-return', 503, unavailable);

  await checkMismatchedReads(t, pool, origin);
  await pool.query(`CREATE TABLE public.schema_migrations (
    version integer PRIMARY KEY CONSTRAINT reject_fixture_version CHECK (version <> 1)
  )`);
  await assert.rejects(migrate(pool), /Unexpected migration state/);
  const { rows: [rollback] } = await pool.query(`SELECT
    to_regclass('public.synthetic_records') AS records,
    (SELECT count(*)::integer FROM public.schema_migrations) AS versions`);
  assert.deepEqual(rollback, { records: null, versions: 0 });
  await pool.query('DROP TABLE public.schema_migrations');
  await migrate(pool);
  await checkRecordSchema(t, pool);
  await expectJson(origin, '/health/ready', 200, { status: 'ok' });
  await expectJson(origin, '/api/records/sample-return', 404, { error: 'not found' });
  await seed(pool);
  await expectJson(origin, '/api/records/sample-return', 200, { key: 'sample-return', label: 'Sample return' });

  await pool.query('DELETE FROM public.schema_migrations WHERE version = 1');
  assert.equal((await pool.query('SELECT key, label FROM public.synthetic_records')).rowCount, 1);
  await expectJson(origin, '/health/ready', 503, unavailable);
  await expectJson(origin, '/api/records/sample-return', 503, unavailable);
  await pool.query('INSERT INTO public.schema_migrations (version) VALUES (1)');
}

async function checkApiLifecycle(t: TestContext, pool: pg.Pool, connectionString: string, endpoint: string) {
  // The legacy tests install untracked definitions in this same disposable
  // database. Move them aside before testing a clean deployment ledger.
  await pool.query('ALTER SCHEMA firm_access RENAME TO fixture_access');
  await pool.query('ALTER SCHEMA protected_audit RENAME TO fixture_audit');
  await pool.query('DROP TABLE public.fixture_records');
  await checkPrivateLogin(pool, endpoint);
  await withApi('', async origin => {
    await expectJson(origin, '/health', 200, { status: 'ok' });
    await expectJson(origin, '/health/ready', 503, unavailable);
    await expectJson(origin, '/api/records/sample-return', 503, unavailable);
  });

  await withApi(connectionString, async origin => {
    await checkEmptyAndSeededReads(t, pool, origin);
    await checkDisconnectedReads(pool, origin);
    await checkSharedDeadline(t, pool, origin);
    await checkPoolRecovery(pool, origin);
  });
}

async function checkReseed(pool: pg.Pool, origin: string) {
  await migrate(pool);
  await seed(pool);
  await seed(pool);
  const { rows } = await pool.query('SELECT key, label FROM public.synthetic_records');
  assert.deepEqual(rows, [{ key: 'sample-return', label: 'Sample return' }]);
  await expectJson(origin, '/api/records/sample-return', 200, rows[0]);
  return rows[0];
}

async function checkOutage(t: TestContext, origin: string) {
  const started = performance.now();
  await Promise.all([
    expectJson(origin, '/health', 200, { status: 'ok' }),
    expectJson(origin, '/health/ready', 503, unavailable),
    expectJson(origin, '/api/records/sample-return', 503, unavailable),
  ]);
  const elapsed = performance.now() - started;
  t.diagnostic(`Database outage HTTP batch completed in ${elapsed.toFixed(1)} ms`);
  assert.ok(elapsed < sharedDeadlineMs + ciToleranceMs, 'unavailable database responses must be bounded');
}

test('PostgreSQL 17 migration, seed, and API lifecycle', { timeout: 180_000 }, async (t) => {
  // All mutation and teardown targets come from this invocation's container.
  // A caller-supplied DATABASE_URL is never used for fixture operations.
  const dockerOptions = await localDocker();
  const docker = (...args: string[]) => dockerCommand([...dockerOptions, ...args]);
  const name = `principle-api-test-${randomUUID()}`;
  const { port } = await reserveLoopback();
  const endpoint = `${loopback}:${port}`;
  const password = randomUUID();
  async function removeFixture() {
    try {
      await docker('rm', '--force', '--volumes', name);
    } catch (error) {
      const { stderr } = error as { stderr?: string };
      if (stderr?.trim() !== `Error response from daemon: No such container: ${name}`) throw error;
    }
  }
  try {
    await dockerCommand([
      ...dockerOptions, 'create', '--name', name, '--publish', `${endpoint}:5432`,
      '--env', `POSTGRES_DB=${fixtureDatabase}`, '--env', 'POSTGRES_PASSWORD',
      '--env', 'POSTGRES_HOST_AUTH_METHOD=scram-sha-256', 'postgres:17',
    ], { ...process.env, POSTGRES_PASSWORD: password });
    await docker('start', name);
    assert.equal(await docker('port', name, '5432/tcp'), endpoint);
    const connectionString = `postgresql://postgres:${password}@${endpoint}/${fixtureDatabase}`;
    const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 1_000 });
    pool.on('error', () => {});
    try {
      const { rows: [fixture] } = await waitForPostgres(pool);
      assert.equal(fixture.database, fixtureDatabase);
      assert.equal(Math.floor(fixture.version / 10_000), 17);
      const expectedSystemId = await docker('exec', '--user', 'postgres', name, 'psql',
        '-XAt', '-v', 'ON_ERROR_STOP=1', '-h', '/var/run/postgresql', '-U', 'postgres', '-d', fixtureDatabase,
        '-c', 'SELECT system_identifier::text FROM pg_control_system()');
      assert.match(expectedSystemId, /^\d+$/);
      const { rows: [identity] } = await pool.query('SELECT system_identifier::text AS id FROM pg_control_system()');
      assert.equal(identity.id, expectedSystemId, 'published port must reach the fixture cluster');
      await checkAdminInvites(t, pool, connectionString, expectedSystemId);
      await checkProvisioning(t, pool, connectionString);
      await checkFirmAccess(t, pool, connectionString);
      await checkRetention(t, pool);
      await checkApiLifecycle(t, pool, connectionString, endpoint);

      await withApi(connectionString, async origin => {
        const sample = await checkReseed(pool, origin);
        await docker('stop', '--time', '1', name);
        await checkOutage(t, origin);

        await docker('start', name);
        assert.equal(await docker('port', name, '5432/tcp'), endpoint);
        await waitForPostgres(pool);
        const { rows: [restartedIdentity] } = await pool.query('SELECT system_identifier::text AS id FROM pg_control_system()');
        assert.equal(restartedIdentity.id, expectedSystemId, 'restarted endpoint must reach the fixture cluster');
        await expectJson(origin, '/health/ready', 200, { status: 'ok' });
        await expectJson(origin, '/api/records/sample-return', 200, sample);
      });
    } finally {
      await pool.end();
    }
  } finally {
    await removeFixture();
  }
});
