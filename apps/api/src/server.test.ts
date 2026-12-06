import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import test from 'node:test';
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

test('npm start serves GET /health on loopback', { timeout: 10_000 }, async (t) => {
  const npmCli = process.env.npm_execpath;
  assert.ok(npmCli, 'Run the startup smoke test through npm test');
  const isWindows = process.platform === 'win32';
  const child = spawn(process.execPath, [npmCli, 'start', '--workspace', 'apps/api'], {
    cwd: new URL('../../../', import.meta.url),
    env: { ...process.env, PORT: '0' },
    detached: !isWindows,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const closed = once(child, 'close');
  const output = createInterface({ input: child.stdout });
  t.after(async () => {
    output.close();
    if (child.pid && isWindows) {
      if (child.exitCode === null && child.signalCode === null) {
        const cleanup = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          stdio: ['ignore', 'ignore', 'inherit'],
        });
        const [code] = await once(cleanup, 'close');
        if (child.exitCode === null && child.signalCode === null) {
          assert.equal(code, 0, 'taskkill failed to stop the npm start process tree');
        }
      }
    } else if (child.pid) {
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
