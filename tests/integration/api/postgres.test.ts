import { checkAdminInvites } from './admin-invites.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { createServer, Socket } from 'node:net';
import { performance } from 'node:perf_hooks';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import pg from 'pg';
import { openDatabasePool } from '../../../apps/api/src/database-connection.ts';
import { createDatabase, databaseDeadlineMs } from '../../../apps/api/src/db.ts';
import { migrate } from '../../../deploy/database/src/migration-runner.ts';
import { seed } from '../../../deploy/database/src/seed-demo.ts';
import { checkFirmAccess } from './firm-access.ts';
import { checkRecordSchema } from './record-schema.ts';
import { checkRetention } from './retention.ts';
import { checkProvisioning } from './provisioning.ts';
import { createApiServer, loopback } from '../../../apps/api/src/server.ts';

const run = promisify(execFile);
const fixtureDatabase = 'principle_integration';
const unavailable = { error: 'service unavailable' };
const sharedDeadlineMs = 750;
const ciToleranceMs = 200;

// Identify actual blocked reads regardless of how a query builder quotes names.
const ledgerWaiters = `FROM pg_stat_activity a
  WHERE a.datname = current_database() AND $1::integer = ANY(pg_blocking_pids(a.pid))
    AND EXISTS (SELECT FROM pg_locks l WHERE l.pid = a.pid AND l.locktype = 'relation'
      AND l.relation = 'public.schema_migrations'::regclass
      AND l.mode = 'AccessShareLock' AND NOT l.granted)`;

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

async function selectFixturePort() {
  const listener = createServer();
  listener.listen(0, loopback);
  await once(listener, 'listening');
  try {
    const address = listener.address();
    assert.ok(address && typeof address === 'object');
    return address.port;
  } finally {
    await listener[Symbol.asyncDispose]();
  }
}

async function startApi(connectionString: string) {
  const connection = connectionString
    ? await openDatabasePool(connectionString, undefined, 'runtime', {
      max: 4,
      connectionTimeoutMillis: databaseDeadlineMs,
    })
    : undefined;
  const server = createApiServer(connection ? createDatabase(connection.pool, connection.close) : undefined);
  server.listen(0, loopback);
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    origin: `http://${loopback}:${address.port}`,
    async close() {
      if (!server.listening) return;
      const closed = server[Symbol.asyncDispose]();
      server.closeAllConnections();
      await closed;
    },
  };
}

async function expectJson(origin: string, path: string, status: number, body: object) {
  const response = await fetch(`${origin}${path}`, { signal: AbortSignal.timeout(2_500) });
  assert.equal(response.status, status, path);
  assert.equal(response.headers.get('content-type'), 'application/json');
  assert.deepEqual(await response.json(), body);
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

test('PostgreSQL 17 migration, seed, and API lifecycle', { timeout: 180_000 }, async (t) => {
  // All mutation and teardown targets come from this invocation's container.
  // A caller-supplied DATABASE_URL is never used for fixture operations.
  const dockerOptions = await localDocker();
  const docker = (...args: string[]) => dockerCommand([...dockerOptions, ...args]);
  const name = `principle-api-test-${randomUUID()}`;
  const endpoint = `${loopback}:${await selectFixturePort()}`;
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
      await checkAdminInvites(t, pool, connectionString);
      await checkProvisioning(t, pool, connectionString);
      await checkFirmAccess(t, pool, connectionString);
      await checkRetention(t, pool);
      // The legacy tests install untracked definitions in this same disposable
      // database. Move them aside before testing a clean deployment ledger.
      await pool.query('ALTER SCHEMA firm_access RENAME TO fixture_access');
      await pool.query('ALTER SCHEMA protected_audit RENAME TO fixture_audit');
      await pool.query('DROP TABLE public.fixture_records');

      // Exercise the private-mode login against real PostgreSQL with an empty
      // schema. Substitute only the connector transport, not the login itself.
      await pool.query('CREATE DATABASE principle_staging');
      await pool.query("CREATE ROLE principle_staging_runtime LOGIN PASSWORD 'fixture-only'");
      const privateFixture = await openDatabasePool(
        'postgresql://principle_staging_runtime:fixture-only@localhost/principle_staging',
        'fixture:local:postgres', 'runtime', { connectionTimeoutMillis: 750 }, () => ({
          async getOptions() {
            return {
              stream() {
                const socket = new Socket();
                const connect = socket.connect.bind(socket);
                socket.connect = () => connect({
                  host: loopback, port: Number(endpoint.split(':')[1]),
                });
                return socket;
              },
            };
          },
          close() {},
        }),
      );
      try {
        assert.equal((await privateFixture.pool.query("SELECT to_regclass('public.schema_migrations') AS schema"))
          .rows[0].schema, null);
      } finally {
        await privateFixture.close();
      }

      const unconfigured = await startApi('');
      try {
        await expectJson(unconfigured.origin, '/health', 200, { status: 'ok' });
        await expectJson(unconfigured.origin, '/health/ready', 503, unavailable);
        await expectJson(unconfigured.origin, '/api/records/sample-return', 503, unavailable);
      } finally {
        await unconfigured.close();
      }

      const api = await startApi(connectionString);
      try {
        await expectJson(api.origin, '/health/ready', 503, unavailable);
        await expectJson(api.origin, '/api/records/sample-return', 503, unavailable);

        await checkMismatchedReads(t, pool, api.origin);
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
        await expectJson(api.origin, '/health/ready', 200, { status: 'ok' });
        await expectJson(api.origin, '/api/records/sample-return', 404, { error: 'not found' });
        await seed(pool);
        await expectJson(api.origin, '/api/records/sample-return', 200, { key: 'sample-return', label: 'Sample return' });

        await pool.query('DELETE FROM public.schema_migrations WHERE version = 1');
        assert.equal((await pool.query('SELECT key, label FROM public.synthetic_records')).rowCount, 1);
        await expectJson(api.origin, '/health/ready', 503, unavailable);
        await expectJson(api.origin, '/api/records/sample-return', 503, unavailable);
        await pool.query('INSERT INTO public.schema_migrations (version) VALUES (1)');

        const disconnectLocker = await pool.connect();
        let discardDisconnectLocker = true;
        try {
          await disconnectLocker.query('BEGIN');
          const { rows: [blocker] } = await disconnectLocker.query('SELECT pg_backend_pid() AS pid');
          await disconnectLocker.query('LOCK TABLE public.schema_migrations IN ACCESS EXCLUSIVE MODE');
          const started = performance.now();
          await Promise.all([
            expectJson(api.origin, '/health/ready', 503, unavailable),
            expectJson(api.origin, '/api/records/sample-return', 503, unavailable),
            (async () => {
              const terminated = new Set<number>();
              while (terminated.size < 2 && performance.now() - started < 750) {
                const { rows } = await pool.query<{ pid: number; stopped: boolean }>(`
                  SELECT pid, pg_terminate_backend(pid) AS stopped ${ledgerWaiters}`, [blocker.pid]);
                for (const row of rows) {
                  if (row.stopped) terminated.add(row.pid);
                }
                if (terminated.size < 2) await delay(10);
              }
              assert.equal(terminated.size, 2, 'both API queries must be disconnected while blocked');
            })(),
          ]);
          await expectJson(api.origin, '/health', 200, { status: 'ok' });
        } finally {
          try {
            await disconnectLocker.query('ROLLBACK');
            discardDisconnectLocker = false;
          } finally {
            disconnectLocker.release(discardDisconnectLocker);
          }
        }
        await expectJson(api.origin, '/health/ready', 200, { status: 'ok' });
        await expectJson(api.origin, '/api/records/sample-return', 200, { key: 'sample-return', label: 'Sample return' });

        const locker = await pool.connect();
        let discardLocker = true;
        try {
          await locker.query('BEGIN');
          await locker.query('LOCK TABLE public.schema_migrations IN ACCESS EXCLUSIVE MODE');
          const { rows: [blocker] } = await locker.query('SELECT pg_backend_pid() AS pid');
          const blockedQueries = async () => {
            const { rows } = await pool.query<{ pid: number }>(`SELECT pid ${ledgerWaiters}`, [blocker.pid]);
            return rows;
          };
          const started = performance.now();
          const occupyingRequests = Array.from({ length: 4 }, () =>
            expectJson(api.origin, '/health/ready', 503, unavailable));
          const queuedRequest = async () => {
            let occupied = await blockedQueries();
            while (occupied.length < 4 && performance.now() - started < 200) {
              await delay(10);
              occupied = await blockedQueries();
            }
            assert.equal(occupied.length, 4, 'all four API pool slots must be occupied before the next request');
            const originalPids = new Set(occupied.map(({ pid }) => pid));

            const queuedAt = performance.now();
            const response = expectJson(api.origin, '/api/records/sample-return', 503, unavailable).then(() => {
              const elapsed = performance.now() - queuedAt;
              t.diagnostic(`Queued and blocked database HTTP response completed in ${elapsed.toFixed(1)} ms`);
              assert.ok(elapsed < sharedDeadlineMs + ciToleranceMs,
                'pool acquisition and the blocked query must share one HTTP deadline');
            });
            const releaseSlotAndObserveQuery = async () => {
              await delay(350);
              const stillOccupied = await blockedQueries();
              assert.equal(stillOccupied.filter(({ pid }) => originalPids.has(pid)).length, 4,
                'the pool must stay occupied during the queue wait');
              const { rows: [terminated] } = await pool.query<{ stopped: boolean }>(
                'SELECT pg_terminate_backend($1::integer) AS stopped', [occupied[0].pid]);
              assert.equal(terminated.stopped, true);
              while (performance.now() - queuedAt < sharedDeadlineMs) {
                if ((await blockedQueries()).some(({ pid }) => !originalPids.has(pid))) return;
                await delay(10);
              }
              assert.fail('the queued request must acquire a client and reach the table lock before its deadline');
            };
            const results = await Promise.allSettled([response, releaseSlotAndObserveQuery()]);
            for (const result of results) {
              if (result.status === 'rejected') throw result.reason;
            }
          };
          const results = await Promise.allSettled([
            ...occupyingRequests,
            expectJson(api.origin, '/health', 200, { status: 'ok' }),
            queuedRequest(),
          ]);
          for (const result of results) {
            if (result.status === 'rejected') throw result.reason;
          }
          const cleanupDeadline = performance.now() + ciToleranceMs;
          let blocked = await blockedQueries();
          while (blocked.length > 0 && performance.now() < cleanupDeadline) {
            await delay(10);
            blocked = await blockedQueries();
          }
          assert.deepEqual(blocked, [], 'timed-out API statements must stop waiting while the table lock is held');
        } finally {
          try {
            await locker.query('ROLLBACK');
            discardLocker = false;
          } finally {
            locker.release(discardLocker);
          }
        }
        const recoveryLocker = await pool.connect();
        let discardRecoveryLocker = true;
        try {
          await recoveryLocker.query('BEGIN');
          const { rows: [blocker] } = await recoveryLocker.query('SELECT pg_backend_pid() AS pid');
          await recoveryLocker.query('LOCK TABLE public.schema_migrations IN ACCESS EXCLUSIVE MODE');
          const started = performance.now();
          const observeRecovery = async () => {
            try {
              while (performance.now() - started < 600) {
                const { rowCount } = await pool.query(`
                  SELECT DISTINCT pid ${ledgerWaiters}`, [blocker.pid]);
                if (rowCount === 4) return;
                await delay(10);
              }
              assert.fail('all four API pool clients must query concurrently after the timeout batch');
            } finally {
              await recoveryLocker.query('ROLLBACK');
              discardRecoveryLocker = false;
            }
          };
          const results = await Promise.allSettled([
            ...Array.from({ length: 3 }, () => expectJson(api.origin, '/health/ready', 200, { status: 'ok' })),
            expectJson(api.origin, '/api/records/sample-return', 200, { key: 'sample-return', label: 'Sample return' }),
            observeRecovery(),
          ]);
          for (const result of results) {
            if (result.status === 'rejected') throw result.reason;
          }
        } finally {
          recoveryLocker.release(discardRecoveryLocker);
        }
      } finally {
        await api.close();
      }

      const restarted = await startApi(connectionString);
      try {
        await migrate(pool);
        await seed(pool);
        await seed(pool);
        const { rows } = await pool.query('SELECT key, label FROM public.synthetic_records');
        assert.deepEqual(rows, [{ key: 'sample-return', label: 'Sample return' }]);
        await expectJson(restarted.origin, '/api/records/sample-return', 200, rows[0]);

        await docker('stop', '--time', '1', name);
        const started = performance.now();
        await Promise.all([
          expectJson(restarted.origin, '/health', 200, { status: 'ok' }),
          expectJson(restarted.origin, '/health/ready', 503, unavailable),
          expectJson(restarted.origin, '/api/records/sample-return', 503, unavailable),
        ]);
        const elapsed = performance.now() - started;
        t.diagnostic(`Database outage HTTP batch completed in ${elapsed.toFixed(1)} ms`);
        assert.ok(elapsed < sharedDeadlineMs + ciToleranceMs, 'unavailable database responses must be bounded');

        await docker('start', name);
        assert.equal(await docker('port', name, '5432/tcp'), endpoint);
        await waitForPostgres(pool);
        const { rows: [restartedIdentity] } = await pool.query('SELECT system_identifier::text AS id FROM pg_control_system()');
        assert.equal(restartedIdentity.id, expectedSystemId, 'restarted endpoint must reach the fixture cluster');
        await expectJson(restarted.origin, '/health/ready', 200, { status: 'ok' });
        await expectJson(restarted.origin, '/api/records/sample-return', 200, rows[0]);
      } finally {
        await restarted.close();
      }
    } finally {
      await pool.end();
    }
  } finally {
    await removeFixture();
  }
});
