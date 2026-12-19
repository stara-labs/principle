import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { IpAddressTypes } from '@google-cloud/cloud-sql-connector';
import { openDatabasePool } from '../../../../apps/api/src/database-connection.ts';

const instance = 'project:test-region:instance';
const runtime = 'postgresql://principle_staging_runtime:sample%2Bpass@localhost/principle_staging';
const migration = runtime.replace('runtime', 'migrator');

test('local pool never uses Cloud SQL', async () => {
  const db = await openDatabasePool('postgresql://127.0.0.1/local', undefined, 'runtime', {}, () => {
    assert.fail('local connection called the connector');
  });
  await db.close();
});

test('both roles preflight private login, then keep their ordinary pool settings', async (t) => {
  const release = t.mock.fn();
  const connect = t.mock.method(pg.Pool.prototype, 'connect', async function (this: pg.Pool) {
    assert.equal(this.options.connectionTimeoutMillis, 5_000);
    return { release, query() { assert.fail('startup preflight must not query the schema'); } };
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const [url, role] of [[runtime, 'runtime'], [migration, 'migrator']] as const) {
    let closed = false;
    const stream = () => { throw new Error('test stream'); };
    const opening = openDatabasePool(url, instance, role, { connectionTimeoutMillis: 750 }, () => ({
      async getOptions(options) {
        assert.deepEqual(options, { instanceConnectionName: instance, ipType: IpAddressTypes.PRIVATE });
        return await new Promise(resolve => setTimeout(() => resolve({ stream }), 65_000));
      },
      close() { closed = true; },
    }));
    t.mock.timers.tick(65_000);
    const { pool, close } = await opening;
    assert.equal(pool.options.stream, stream);
    assert.equal(pool.options.user, `principle_staging_${role}`);
    assert.equal(pool.options.connectionString, undefined);
    assert.equal(pool.options.ssl, false);
    assert.equal(pool.options.connectionTimeoutMillis, 750);
    await close();
    assert.equal(closed, true);
  }
  assert.equal(connect.mock.callCount(), 2);
  assert.deepEqual(release.mock.calls.map(call => call.arguments), [[true], [true]]);
});

test('cloud mode rejects direct targets, URL TLS overrides and the other role', async () => {
  for (const [url, name] of [
    [runtime.replace('localhost', 'remote.invalid'), instance],
    [runtime + '?sslmode=disable', instance],
    [runtime.replace('localhost', 'localhost:5432'), instance],
    [migration, instance], [runtime, ''],
  ]) {
    await assert.rejects(openDatabasePool(url, name, 'runtime', {}, () => {
      assert.fail('invalid configuration initialized a connector');
    }), /Invalid private staging database configuration/);
  }
});

test('connector rejection or missing stream fails closed with a sanitized error', async () => {
  for (const [getOptions, shouldClose] of [
    [async () => { throw new Error('raw metadata error'); }, false],
    [async () => ({}), true],
  ] as const) {
    let closed = false;
    await assert.rejects(openDatabasePool(runtime, instance, 'runtime', {}, () => ({
      getOptions: getOptions as never,
      close() { closed = true; },
    })), { message: 'connector metadata: failed' });
    assert.equal(closed, shouldClose);
  }
});

test('stalled metadata times out and a late successful result is closed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const metadata = Promise.withResolvers<{ stream: () => never }>();
  const close = t.mock.fn();
  const opening = openDatabasePool(runtime, instance, 'runtime', {}, () => ({
    getOptions: () => metadata.promise,
    close,
  }));
  const failed = assert.rejects(opening, { message: 'connector metadata: deadline exceeded' });
  t.mock.timers.tick(100_000);
  await failed;
  assert.equal(close.mock.callCount(), 0);
  metadata.resolve({ stream: () => { assert.fail('late result initialized a database socket'); } });
  await nextTurn();
  assert.equal(close.mock.callCount(), 1);
});

test('cold preflight retries transient networking, but not password or certificate errors', async (t) => {
  const release = t.mock.fn();
  const connect = t.mock.method(pg.Pool.prototype, 'connect', async (): Promise<{ release: typeof release }> => {
    throw Object.assign(new Error('raw network error'), { code: 'ENETUNREACH' });
  });
  connect.mock.mockImplementationOnce(async () => ({ release }), 1);
  const closeConnector = t.mock.fn();
  const connector = () => ({
    async getOptions() { return { stream: () => { assert.fail('test used a real database socket'); } }; },
    close: closeConnector,
  });
  const db = await openDatabasePool(runtime, instance, 'runtime', {}, connector, { budgetMs: 1_000, retryMs: 1 });
  assert.equal(connect.mock.callCount(), 2);
  await db.close();
  assert.equal(release.mock.callCount(), 1);

  for (const [code, count] of [['28P01', 3], ['ERR_TLS_CERT_ALTNAME_INVALID', 4]] as const) {
    connect.mock.mockImplementation(async () => { throw Object.assign(new Error('raw detail'), { code }); });
    await assert.rejects(openDatabasePool(runtime, instance, 'runtime', {}, connector,
      { budgetMs: 1_000, retryMs: 1 }), { message: 'PostgreSQL login: failed' });
    assert.equal(connect.mock.callCount(), count);
  }
  assert.equal(closeConnector.mock.callCount(), 3);
});

test('login deadline is shared with metadata and cleans a late client', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const connectStarted = Promise.withResolvers<void>();
  const acquisition = Promise.withResolvers<{ release: (destroy: boolean) => void }>();
  const release = t.mock.fn();
  t.mock.method(pg.Pool.prototype, 'connect', () => {
    connectStarted.resolve();
    return acquisition.promise;
  });
  const metadata = Promise.withResolvers<{ stream: () => never }>();
  const close = t.mock.fn();
  const opening = openDatabasePool(migration, instance, 'migrator', {}, () => ({
    getOptions: () => metadata.promise,
    close,
  }));
  const failed = assert.rejects(opening, { message: 'PostgreSQL login: deadline exceeded' });
  t.mock.timers.tick(60_000);
  metadata.resolve({ stream: () => { assert.fail('test used a real database socket'); } });
  await connectStarted.promise;
  t.mock.timers.tick(40_000);
  await failed;
  assert.equal(close.mock.callCount(), 1);
  acquisition.resolve({ release });
  await nextTurn();
  assert.deepEqual(release.mock.calls.map(call => call.arguments), [[true]]);
});
