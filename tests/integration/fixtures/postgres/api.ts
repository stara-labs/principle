import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Socket } from 'node:net';
import type pg from 'pg';
import { openDatabasePool } from '../../../../apps/api/src/database-connection.ts';
import { createDatabase, databaseDeadlineMs } from '../../../../apps/api/src/db.ts';
import { createApiServer, loopback } from '../../../../apps/api/src/server.ts';

const unavailable = { error: 'service unavailable' };
const sharedDeadlineMs = 750;
const ciToleranceMs = 200;

async function withApi(connectionString: string, exercise: (origin: string) => Promise<void>) {
  const connection = connectionString
    ? await openDatabasePool(connectionString, undefined, 'runtime', {
      max: 4,
      connectionTimeoutMillis: databaseDeadlineMs,
    })
    : undefined;
  // The API closes its database when the listener closes. Join the same cleanup
  // on failure, including when setup fails before the listener can start.
  let closing: Promise<void> | undefined;
  const close = () => closing ??= connection?.close() ?? Promise.resolve();
  try {
    const server = createApiServer(connection ? createDatabase(connection.pool, close) : undefined);
    try {
      server.listen(0, loopback);
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address === 'object', 'API loopback listener');
      await exercise(`http://${loopback}:${address.port}`);
    } finally {
      const closed = server[Symbol.asyncDispose]();
      server.closeAllConnections();
      await closed;
    }
  } finally {
    await close();
  }
}

async function expectJson(origin: string, path: string, status: number, body: object) {
  const response = await fetch(`${origin}${path}`, { signal: AbortSignal.timeout(2_500) });
  assert.equal(response.status, status, path);
  assert.equal(response.headers.get('content-type'), 'application/json', path + ' content type');
  assert.deepEqual(await response.json(), body, path + ' body');
}

// Exercise the private-mode login against real PostgreSQL with an empty
// schema. Substitute only the connector transport, not the login itself.
async function checkPrivateLogin(pool: pg.Pool, endpoint: string) {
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
    assert.equal((await privateFixture.pool.query("SELECT to_regclass('public.database_readiness') AS schema"))
      .rows[0].schema, null);
  } finally {
    await privateFixture.close();
    await pool.query('DROP ROLE principle_staging_runtime');
  }
}

export { checkPrivateLogin, ciToleranceMs, expectJson, sharedDeadlineMs, unavailable, withApi };
