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

for (const [url, role] of [[runtime, 'runtime'], [migration, 'migrator']] as const) {
  test(role + ' private login', async t => {
    const release = t.mock.fn();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let privateOptions: unknown;
    let timeout: unknown;
    const connect = t.mock.method(pg.Pool.prototype, 'connect', async function (this: pg.Pool) {
      timeout = this.options.connectionTimeoutMillis;
      return { release, query() { throw new Error('startup preflight queried the schema'); } };
    });
    const stream = () => { throw new Error('test stream'); };
    const closed = t.mock.fn();
    const opening = openDatabasePool(url, instance, role, { connectionTimeoutMillis: 750 }, () => ({
      async getOptions(options) {
        privateOptions = options;
        return await new Promise(resolve => setTimeout(() => resolve({ stream }), 65_000));
      },
      close: closed,
    }));
    t.mock.timers.tick(65_000);
    const { pool, close } = await opening;
    const options = { ...pool.options };
    await close();
    await t.test('uses private IP', () => assert.deepEqual(privateOptions, { instanceConnectionName: instance, ipType: IpAddressTypes.PRIVATE }));
    await t.test('preflight deadline', () => assert.equal(timeout, 5_000));
    await t.test('retains connector stream', () => assert.equal(options.stream, stream));
    await t.test('binds role', () => assert.equal(options.user, `principle_staging_${role}`));
    await t.test('drops direct URL', () => assert.equal(options.connectionString, undefined));
    await t.test('leaves TLS to connector', () => assert.equal(options.ssl, false));
    await t.test('restores ordinary deadline', () => assert.equal(options.connectionTimeoutMillis, 750));
    await t.test('closes connector', () => assert.equal(closed.mock.callCount(), 1));
    await t.test('opens one preflight connection', () => assert.equal(connect.mock.callCount(), 1));
    await t.test('discards preflight client', () => assert.deepEqual(release.mock.calls.map(call => call.arguments), [[true]]));
  });
}

for (const [reason, url, name] of [
  ['remote host', runtime.replace('localhost', 'remote.invalid'), instance],
  ['TLS override', runtime + '?sslmode=disable', instance],
  ['explicit port', runtime.replace('localhost', 'localhost:5432'), instance],
  ['wrong role', migration, instance], ['empty instance', runtime, ''],
]) {
  test('cloud mode rejects ' + reason, async () => {
    await assert.rejects(openDatabasePool(url, name, 'runtime', {}, () => {
      throw new Error('invalid configuration initialized a connector');
    }), /Invalid private staging database configuration/);
  });
}

for (const [reason, getOptions, shouldClose] of [
  ['rejected metadata', async () => { throw new Error('raw metadata error'); }, false],
  ['missing stream', async () => ({}), true],
] as const) {
  test(reason, async t => {
    let closed = false;
    const opening = openDatabasePool(runtime, instance, 'runtime', {}, () => ({
      getOptions: getOptions as never,
      close() { closed = true; },
    }));
    const outcome = await Promise.allSettled([opening]);
    await t.test('sanitizes error', () => assert.rejects(opening, { message: 'connector metadata: failed' }));
    if (outcome[0].status === 'fulfilled') await outcome[0].value.close();
    await t.test('connector cleanup', () => assert.equal(closed, shouldClose));
  });
}

test('stalled metadata times out and a late successful result is closed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const metadata = Promise.withResolvers<{ stream: () => never }>();
  const close = t.mock.fn();
  const opening = openDatabasePool(runtime, instance, 'runtime', {}, () => ({
    getOptions: () => metadata.promise,
    close,
  }));
  const failed = Promise.allSettled([opening]);
  t.mock.timers.tick(100_000);
  await failed;
  await t.test('metadata deadline', () => assert.rejects(opening, { message: 'connector metadata: deadline exceeded' }));
  await t.test('no premature close', () => assert.equal(close.mock.callCount(), 0));
  metadata.resolve({ stream: () => { throw new Error('late result initialized a database socket'); } });
  await nextTurn();
  await t.test('closes late stream', () => assert.equal(close.mock.callCount(), 1));
});

function coldConnector(close: () => void) {
  return () => ({
    async getOptions() { return { stream: () => { throw new Error('test used a real database socket'); } }; },
    close,
  });
}

test('cold preflight retries transient networking', async (t) => {
  const release = t.mock.fn();
  const connect = t.mock.method(pg.Pool.prototype, 'connect', async (): Promise<{ release: typeof release }> => {
    throw Object.assign(new Error('raw network error'), { code: 'ENETUNREACH' });
  });
  connect.mock.mockImplementationOnce(async () => ({ release }), 1);
  const closeConnector = t.mock.fn();
  const connector = coldConnector(closeConnector);
  const db = await openDatabasePool(runtime, instance, 'runtime', {}, connector, { budgetMs: 1_000, retryMs: 1 });
  const attempts = connect.mock.callCount();
  await db.close();
  await t.test('one transient retry', () => assert.equal(attempts, 2));
  await t.test('one successful release', () => assert.equal(release.mock.callCount(), 1));

  await t.test('closes the connector', () => assert.equal(closeConnector.mock.callCount(), 1));
});

for (const code of ['28P01', 'ERR_TLS_CERT_ALTNAME_INVALID']) {
  test('cold preflight stops on ' + code, async t => {
    const close = t.mock.fn();
    const connect = t.mock.method(pg.Pool.prototype, 'connect', async () => {
      throw Object.assign(new Error('raw detail'), { code });
    });
    const opening = openDatabasePool(runtime, instance, 'runtime', {}, coldConnector(close),
      { budgetMs: 1_000, retryMs: 1 });
    await Promise.allSettled([opening]);
    await t.test('sanitizes the error', () => assert.rejects(opening, { message: 'PostgreSQL login: failed' }));
    await t.test('never retries', () => assert.equal(connect.mock.callCount(), 1));
    await t.test('closes the connector', () => assert.equal(close.mock.callCount(), 1));
  });
}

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
  const failed = Promise.allSettled([opening]);
  t.mock.timers.tick(60_000);
  metadata.resolve({ stream: () => { throw new Error('test used a real database socket'); } });
  await connectStarted.promise;
  t.mock.timers.tick(40_000);
  await failed;
  await t.test('login deadline', () => assert.rejects(opening, { message: 'PostgreSQL login: deadline exceeded' }));
  await t.test('closes connector on timeout', () => assert.equal(close.mock.callCount(), 1));
  acquisition.resolve({ release });
  await nextTurn();
  await t.test('discards late client', () => assert.deepEqual(release.mock.calls.map(call => call.arguments), [[true]]));
});
