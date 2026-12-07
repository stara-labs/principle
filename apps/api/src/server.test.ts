import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createApiServer, loopback } from './server.ts';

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
    env: { ...process.env, PORT: '0' },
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
