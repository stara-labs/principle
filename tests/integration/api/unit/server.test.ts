import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { createInterface } from 'node:readline';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import pg from 'pg';
import { createDatabase, databaseDeadlineMs, DatabaseDeadlineError, prepareDatabase, sampleRecordKey } from '../../../../apps/api/src/db.ts';
import { createApiServer, loopback } from '../../../../apps/api/src/server.ts';

// The adapter measures elapsed time independently of its timer. Advance both
// clocks together so Prisma startup on a busy host cannot race a simulated wait.
function controlReadClock(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.mock.method(performance, 'now', () => Date.now());
}

test('startup allows cold initialization but abandons a stalled warmup', async t => {
  controlReadClock(t);
  const pool = new pg.Pool();
  t.after(() => pool.end());
  const warning = t.mock.method(console, 'warn', () => {});
  const release = t.mock.fn();
  const started = Promise.withResolvers<void>();
  const client = Object.assign(new EventEmitter(), {
    release,
    async query(sql: string | object) {
      if (typeof sql === 'string') return;
      started.resolve();
      return new Promise<never>(() => {});
    },
  });
  t.mock.method(pool, 'connect', async () => client);
  const startup = prepareDatabase(pool, () => pool.end());
  await started.promise;
  t.mock.timers.tick(databaseDeadlineMs);
  const earlyReleases = release.mock.callCount();
  t.mock.timers.tick(5_000 - databaseDeadlineMs);
  await startup;
  await t.test('allows more than one request budget', () => assert.equal(earlyReleases, 0));
  await t.test('destroys the stalled connection once', () =>
    assert.deepEqual(release.mock.calls.map(call => call.arguments), [[true]]));
  await t.test('reports the startup deadline', () =>
    assert.deepEqual(warning.mock.calls.map(call => call.arguments), [['Database warmup failed (deadline exceeded).']]));
});

test('database discards a client acquired after the request deadline', async (t) => {
  const release = t.mock.fn();
  const query = t.mock.fn(() => {});
  const client = Object.assign(new EventEmitter(), { release, query });
  const acquisition = Promise.withResolvers<typeof client>();
  const connect = t.mock.method(pg.Pool.prototype, 'connect', () => acquisition.promise);
  controlReadClock(t);

  const database = createDatabase(new pg.Pool());
  t.after(() => database.close());

  const read = database.readSample();
  const attempts = connect.mock.callCount();
  const settled = Promise.allSettled([read]);
  t.mock.timers.tick(databaseDeadlineMs);
  await settled;
  await t.test('rejects at shared deadline', () => assert.rejects(read, { message: 'Database deadline exceeded' }));

  acquisition.resolve(client);
  await acquisition.promise;
  await t.test('destroys client exactly once', () => assert.deepEqual(release.mock.calls.map(call => call.arguments), [[true]]));
  await t.test('one acquisition', () => assert.equal(attempts, 1));
  await t.test('never queries late connection', () => assert.equal(query.mock.callCount(), 0));
});

test('database discards a client whose record query stalls at the shared deadline', { timeout: 5_000 }, async (t) => {
  const release = t.mock.fn();
  const queryStarted = Promise.withResolvers<void>();
  const stalledQuery = Promise.withResolvers<never>();
  const query = t.mock.fn(async (sql: string | { values: unknown[] }) => {
    if (typeof sql === 'string') return;
    if (!sql.values.includes(sampleRecordKey)) {
      return { fields: [{ name: 'id', dataTypeID: pg.types.builtins.INT4 }], rows: [[1]] };
    }
    queryStarted.resolve();
    return stalledQuery.promise;
  });
  const client = Object.assign(new EventEmitter(), { release, query });
  const acquisition = Promise.withResolvers<typeof client>();
  t.mock.method(pg.Pool.prototype, 'connect', () => acquisition.promise);
  controlReadClock(t);

  const database = createDatabase(new pg.Pool());
  t.after(() => database.close());

  const read = database.readSample();
  const settled = Promise.allSettled([read]);
  const poolWaitMs = 250;
  t.mock.timers.tick(poolWaitMs);
  acquisition.resolve(client);
  await Promise.race([queryStarted.promise, read.then(() => assert.fail('expected the sample query to stall'))]);
  await t.test('record read follows transaction, timeout and readiness', () => assert.equal(query.mock.callCount(), 4));

  t.mock.timers.tick(databaseDeadlineMs - poolWaitMs - 1);
  const earlyReleases = release.mock.callCount();
  t.mock.timers.tick(1);
  await t.test('keeps client until deadline', () => assert.equal(earlyReleases, 0));
  await settled;
  await t.test('rejects at shared deadline', () => assert.rejects(read, { message: 'Database deadline exceeded' }));
  await t.test('destroys client exactly once', () => assert.deepEqual(release.mock.calls.map(call => call.arguments), [[true]]));
});

async function listen(t: TestContext, root?: string, database?: ReturnType<typeof createDatabase>) {
  const server = createApiServer(database, root);
  t.after(() => {
    const disposed = server[Symbol.asyncDispose]();
    server.closeAllConnections();
    return disposed;
  });
  server.listen(0, loopback);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address !== 'object') throw new Error('expected loopback listener');
  return `http://${loopback}:${address.port}`;
}

test('a readiness deadline stays unavailable and logs no database details', async t => {
  const warning = t.mock.method(console, 'warn', () => {});
  const database = createDatabase(new pg.Pool());
  t.mock.method(database, 'checkReadiness', async () => {
    throw new DatabaseDeadlineError('private diagnostic');
  });
  const origin = await listen(t, undefined, database);
  const response = await fetch(origin + '/health/ready', { signal: t.signal });
  await t.test('status', () => assert.equal(response.status, 503));
  await t.test('neutral body', async () => assert.deepEqual(await response.json(), { error: 'service unavailable' }));
  await t.test('fixed warning', () =>
    assert.deepEqual(warning.mock.calls.map(call => call.arguments), [['Database readiness deadline exceeded.']]));
});

for (const { path, status, body, mediaType } of [
  { path: '/health', status: 200, body: { status: 'ok' }, mediaType: 'application/json' },
  { path: '/missing', status: 404, body: { error: 'not found' } },
]) {
  test('GET ' + path, { timeout: 5_000 }, async t => {
    const origin = await listen(t);
    const response = await fetch(origin + path, { signal: t.signal });
    await t.test('status', () => assert.equal(response.status, status));
    if (mediaType) await t.test('media type', () => assert.equal(response.headers.get('content-type'), mediaType));
    await t.test('JSON body', async () => assert.deepEqual(await response.json(), body));
  });
}

test('API entry point starts and serves GET /health on loopback', { timeout: 10_000 }, async (t) => {
  // Start the server directly so this PID is the listener, not a launcher.
  const child = spawn(process.execPath, ['src/server.ts'], {
    cwd: new URL('../../../../apps/api/', import.meta.url),
    env: { PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  // Observe process exit independently of the stdout stream closing.
  const exited = once(child, 'exit');
  const output = createInterface({ input: child.stdout });

  t.after(async () => {
    const deadline = new AbortController();
    try {
      output.close();
      if (!child.pid) return; // The startup assertion reports the spawn error.
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill('SIGKILL');
      await Promise.race([
        exited,
        delay(1_000, undefined, { signal: deadline.signal }).then(() => {
          assert.fail('API test process did not exit after forced teardown');
        }),
      ]);
    } finally {
      deadline.abort();
      child.stdout.destroy();
      child.unref();
    }
  });

  const origin = await Promise.race([
    (async () => {
      for await (const line of output) {
        const match = /^API listening at (http:\/\/127\.0\.0\.1:[1-9]\d*)$/.exec(line);
        if (match) return match[1];
      }
      assert.fail('API process closed stdout before reporting a loopback listener');
    })(),
    exited.then(([code, signal]) => {
      assert.fail(`API process exited before reporting a loopback listener (${code ?? signal})`);
    }),
  ]);
  const health = await fetch(`${origin}/health`, { signal: t.signal });
  await t.test('health status', () => assert.equal(health.status, 200));
  await t.test('health body', async () => assert.deepEqual(await health.json(), { status: 'ok' }));
});

test('invalid private database configuration stops startup without logging its credentials', async () => {
  const fakePassword = 'synthetic-test-password';
  await assert.rejects(promisify(execFile)(process.execPath, ['src/server.ts'], {
    cwd: new URL('../../../../apps/api/', import.meta.url),
    env: {
      PORT: '0',
      CLOUD_SQL_INSTANCE: 'test-project:us-central1:test-instance',
      // Connector mode rejects real hosts in DATABASE_URL.
      DATABASE_URL: `postgresql://principle_staging_runtime:${fakePassword}@127.0.0.1/principle_staging`,
    },
    timeout: 5_000,
  }), {
    code: 1,
    stdout: '',
    stderr: 'API database initialization failed.\n',
  });
});

for (const path of ['/', '/preview/cpa', '/preview/client?review=1', '/preview/elsewhere', '/preview/client/missing', '/api/records/unknown', '/join']) {
  test('preview server GET ' + path, { timeout: 5_000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'principle-preview-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await writeFile(join(root, 'index.html'), '<div id="root"></div>');
    const origin = await listen(t, root);
    const response = await fetch(origin + path, { signal: t.signal });
    const document = ['/', '/preview/cpa', '/preview/client?review=1'].includes(path);
    await t.test('status', () => assert.equal(response.status, document ? 200 : 404));
    if (document) {
      await t.test('serves HTML', () => assert.match(response.headers.get('content-type') ?? '', /^text\/html/));
      await t.test('entry document', async () => assert.equal(await response.text(), '<div id="root"></div>'));
    } else {
      await t.test('neutral rejection', async () => assert.deepEqual(await response.json(), { error: 'not found' }));
    }
  });
}

for (const path of [
  '/api/staff/verification', '/api/staff/activation', '/api/organization/profile',
  '/api/admin/members', '/api/admin/members/change',
]) {
  test('default API leaves POST ' + path + ' unregistered', async t => {
    const origin = await listen(t);
    const response = await fetch(origin + path, {
      method: 'POST', signal: t.signal, headers: { origin, 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(response.status, 404);
  });
}
