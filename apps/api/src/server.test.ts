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
  let childClosed = false;
  const closed = once(child, 'close').then((result) => {
    childClosed = true;
    return result;
  });
  const output = createInterface({ input: child.stdout });

  async function waitForClose(close: Promise<unknown[]>) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<undefined>((resolve) => {
      timer = setTimeout(resolve, 1_000);
    });
    try {
      return await Promise.race([close, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  function signalProcessGroup(pid: number, signal: NodeJS.Signals) {
    try {
      process.kill(-pid, signal);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }

  t.after(async () => {
    output.close();
    try {
      const pid = child.pid;
      if (pid && isWindows && !childClosed) {
        const cleanup = spawn('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
          stdio: ['ignore', 'ignore', 'inherit'],
        });
        try {
          const result = await waitForClose(once(cleanup, 'close'));
          assert.ok(result, 'taskkill timed out while stopping the npm start process tree');
          if (result[0] !== 0) {
            assert.ok(await waitForClose(closed), `taskkill exited with code ${result[0]} and npm start did not close`);
            return;
          }
        } finally {
          cleanup.unref();
          if (cleanup.exitCode === null && cleanup.signalCode === null) cleanup.kill();
        }
      } else if (pid && !isWindows) {
        signalProcessGroup(pid, 'SIGTERM');
        if (await waitForClose(closed)) return;
        signalProcessGroup(pid, 'SIGKILL');
      }
      assert.ok(await waitForClose(closed), 'npm start did not close after forced teardown');
    } finally {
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
