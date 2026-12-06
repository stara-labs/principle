import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { createApiServer, loopback } from './server.ts';

test('GET /health returns JSON and an unmapped route returns 404', async (t) => {
  const server = createApiServer();
  t.after(() => server[Symbol.asyncDispose]());
  server.listen(0, loopback);
  await once(server, 'listening');

  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://${loopback}:${address.port}`;

  const health = await fetch(`${origin}/health`);
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('content-type'), 'application/json');
  assert.deepEqual(await health.json(), { status: 'ok' });

  const missing = await fetch(`${origin}/missing`);
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'not found' });
});

test('npm start serves GET /health on loopback', { timeout: 10_000 }, async (t) => {
  const child = spawn('npm', ['start', '--workspace', 'apps/api'], {
    cwd: new URL('../../../', import.meta.url),
    env: { ...process.env, PORT: '0' },
    detached: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const closed = once(child, 'close');
  const output = createInterface({ input: child.stdout });
  t.after(async () => {
    output.close();
    if (child.pid) {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
    await closed;
  });

  const origin = await Promise.race([
    (async () => {
      for await (const line of output) {
        const match = /^API listening at (http:\/\/127\.0\.0\.1:[1-9]\d*)$/.exec(line);
        if (match) return match[1];
      }
      assert.fail('npm start closed stdout before reporting a loopback listener');
    })(),
    closed.then(([code, signal]) => {
      assert.fail(`npm start exited before reporting a loopback listener (${code ?? signal})`);
    }),
  ]);
  const health = await fetch(`${origin}/health`, { signal: t.signal });
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
});
