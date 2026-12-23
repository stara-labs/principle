import { checkAdminInvites } from './admin-invites.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import pg from 'pg';
import { createDeployment, type Deployment } from '../fixtures/postgres/deployment.ts';
import { checkFirmAccess } from './firm-access.ts';
import { checkRecordSchema } from './record-schema.ts';
import { checkRetention } from './retention.ts';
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
  await pool.query(`CREATE TABLE public.database_readiness (id bigint PRIMARY KEY);
    INSERT INTO public.database_readiness VALUES (1);
    CREATE TABLE public.synthetic_records (key text PRIMARY KEY, label text);
    INSERT INTO public.synthetic_records VALUES ('sample-return', NULL);
    GRANT SELECT ON public.database_readiness, public.synthetic_records TO principle_staging_runtime`);
  try {
    await t.test('readiness rejects a string-valued readiness id', () =>
      expectJson(origin, '/health/ready', 503, unavailable));
    await pool.query('ALTER TABLE public.database_readiness ALTER COLUMN id TYPE integer');
    await expectJson(origin, '/health/ready', 200, { status: 'ok' });
    await t.test('a present sample with a missing label is unavailable', () =>
      expectJson(origin, '/api/records/sample-return', 503, unavailable));
  } finally {
    await pool.query('DROP TABLE public.synthetic_records, public.database_readiness');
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

async function checkEmptyAndSeededReads(t: TestContext, pool: pg.Pool, origin: string, release: Deployment) {
  await expectJson(origin, '/health/ready', 503, unavailable);
  await expectJson(origin, '/api/records/sample-return', 503, unavailable);

  await checkMismatchedReads(t, pool, origin);
  await release.deploy(fixtureDatabase, 'migrate');
  await checkRecordSchema(t, pool);
  await expectJson(origin, '/health/ready', 200, { status: 'ok' });
  await expectJson(origin, '/api/records/sample-return', 404, { error: 'not found' });
  await release.deploy(fixtureDatabase, 'seed');
  await expectJson(origin, '/api/records/sample-return', 200, { key: 'sample-return', label: 'Sample return' });

  await pool.query('DELETE FROM public.database_readiness WHERE id = 1');
  assert.equal((await pool.query('SELECT key, label FROM public.synthetic_records')).rowCount, 1);
  await expectJson(origin, '/health/ready', 503, unavailable);
  await expectJson(origin, '/api/records/sample-return', 503, unavailable);
  await pool.query('INSERT INTO public.database_readiness (id) VALUES (1)');
}

async function checkApiLifecycle(t: TestContext, pool: pg.Pool, release: Deployment) {
  await withApi('', async origin => {
    await expectJson(origin, '/health', 200, { status: 'ok' });
    await expectJson(origin, '/health/ready', 503, unavailable);
    await expectJson(origin, '/api/records/sample-return', 503, unavailable);
  });

  await withApi(release.url('principle_staging_runtime', fixtureDatabase), async origin => {
    await checkEmptyAndSeededReads(t, pool, origin, release);
    await checkDisconnectedReads(pool, origin);
    await checkSharedDeadline(t, pool, origin);
    await checkPoolRecovery(pool, origin);
  });
}

async function checkReseed(pool: pg.Pool, origin: string, release: Deployment) {
  await release.deploy(fixtureDatabase, 'migrate');
  await release.deploy(fixtureDatabase, 'seed');
  await release.deploy(fixtureDatabase, 'seed');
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

test('PostgreSQL 17 migration, seed, and API lifecycle', { timeout: 300_000 }, async (t) => {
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
      await checkPrivateLogin(pool, endpoint);
      const release = await createDeployment(pool, connectionString);
      await release.prepare(pool, fixtureDatabase);
      await checkApiLifecycle(t, pool, release);
      await checkAdminInvites(t, pool, connectionString, expectedSystemId, release);

      await withApi(release.url('principle_staging_runtime', fixtureDatabase), async origin => {
        const sample = await checkReseed(pool, origin, release);
        await checkFirmAccess(t, pool, connectionString);
        await checkRetention(t, pool);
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
