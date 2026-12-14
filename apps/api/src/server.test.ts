import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import pg from 'pg';
import { createDatabase, databaseDeadlineMs } from './db.ts';
import { createApiServer, loopback } from './server.ts';

test('database discards a client acquired after the request deadline', async (t) => {
  const release = t.mock.fn((_destroy: boolean) => {});
  const query = t.mock.fn(() => {});
  const client = Object.assign(new EventEmitter(), { release, query });
  const acquisition = Promise.withResolvers<typeof client>();
  const connect = t.mock.method(pg.Pool.prototype, 'connect', () => acquisition.promise);
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const database = createDatabase('postgresql://127.0.0.1/late_acquisition_test');
  t.after(() => database.close());

  const read = database.readSample();
  assert.equal(connect.mock.callCount(), 1);
  const rejected = assert.rejects(read, { message: 'Database deadline exceeded' });
  t.mock.timers.tick(databaseDeadlineMs);
  await rejected;

  acquisition.resolve(client);
  await acquisition.promise;
  assert.deepEqual(release.mock.calls.map((call) => call.arguments), [[true]]);
  assert.equal(query.mock.callCount(), 0);
});

test('database discards a client whose record query stalls at the shared deadline', { timeout: 5_000 }, async (t) => {
  const release = t.mock.fn((_destroy: boolean) => {});
  const queryStarted = Promise.withResolvers<void>();
  const stalledQuery = Promise.withResolvers<never>();
  const query = t.mock.fn(async (sql: string) => {
    if (sql === 'BEGIN READ ONLY' || sql.startsWith("SELECT set_config('statement_timeout'")) return;
    assert.match(sql, /FROM \(VALUES \(1\)\)/);
    queryStarted.resolve();
    return stalledQuery.promise;
  });
  const client = Object.assign(new EventEmitter(), { release, query });
  const acquisition = Promise.withResolvers<typeof client>();
  t.mock.method(pg.Pool.prototype, 'connect', () => acquisition.promise);
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const database = createDatabase('postgresql://127.0.0.1/stalled_query_test');
  t.after(() => database.close());

  const read = database.readSample();
  const rejected = assert.rejects(read, { message: 'Database deadline exceeded' });
  const poolWaitMs = 250;
  t.mock.timers.tick(poolWaitMs);
  acquisition.resolve(client);
  await queryStarted.promise;

  t.mock.timers.tick(databaseDeadlineMs - poolWaitMs - 1);
  assert.equal(release.mock.callCount(), 0);
  t.mock.timers.tick(1);
  await rejected;
  assert.deepEqual(release.mock.calls.map((call) => call.arguments), [[true]]);
});

test('GET /health returns JSON and an unmapped route returns 404', { timeout: 5_000 }, async (t) => {
  const server = createApiServer();
  t.after(() => {
    const disposed = server[Symbol.asyncDispose]();
    server.closeAllConnections();
    return disposed;
  });
  server.listen(0, loopback);
  await once(server, 'listening');

  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://${loopback}:${address.port}`;

  const health = await fetch(`${origin}/health`, { signal: t.signal });
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('content-type'), 'application/json');
  assert.deepEqual(await health.json(), { status: 'ok' });

  const missing = await fetch(`${origin}/missing`, { signal: t.signal });
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'not found' });
});

test('API entry point starts and serves GET /health on loopback', { timeout: 10_000 }, async (t) => {
  // Start the server directly so this PID is the listener, not a launcher.
  const child = spawn(process.execPath, ['src/server.ts'], {
    cwd: new URL('../', import.meta.url),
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
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
});

test('invalid private database configuration stops startup without logging its credentials', async () => {
  const fakePassword = 'synthetic-test-password';
  await assert.rejects(promisify(execFile)(process.execPath, ['src/server.ts'], {
    cwd: new URL('../', import.meta.url),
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
