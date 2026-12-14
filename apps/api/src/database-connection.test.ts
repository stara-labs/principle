import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IpAddressTypes } from '@google-cloud/cloud-sql-connector';
import { openDatabasePool } from './database-connection.ts';

const instance = 'project:test-region:instance';
const runtime = 'postgresql://principle_staging_runtime:sample%2Bpass@localhost/principle_staging';
const migration = runtime.replace('runtime', 'migrator');

test('local pool never uses Cloud SQL', async () => {
  const db = await openDatabasePool('postgresql://127.0.0.1/local', undefined, 'runtime', {}, () => {
    assert.fail('local connection called the connector');
  });
  await db.close();
});

test('both roles select PRIVATE connector transport and close it', async () => {
  for (const [url, role] of [[runtime, 'runtime'], [migration, 'migrator']] as const) {
    let closed = false;
    const stream = () => { throw new Error('test stream'); };
    const { pool, close } = await openDatabasePool(url, instance, role, {}, () => ({
      async getOptions(options) {
        assert.deepEqual(options, { instanceConnectionName: instance, ipType: IpAddressTypes.PRIVATE });
        return { stream };
      },
      close() { closed = true; },
    }));
    assert.equal(pool.options.stream, stream);
    assert.equal(pool.options.user, `principle_staging_${role}`);
    assert.equal(pool.options.connectionString, undefined);
    assert.equal(pool.options.ssl, false);
    await close();
    assert.equal(closed, true);
  }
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

test('connector rejection or missing stream fails closed', async () => {
  for (const getOptions of [
    async () => { throw new Error('instance identity rejected'); },
    async () => ({}),
  ]) {
    let closed = false;
    await assert.rejects(openDatabasePool(runtime, instance, 'runtime', {}, () => ({
      getOptions: getOptions as never,
      close() { closed = true; },
    })), /instance identity rejected|secure transport/);
    assert.equal(closed, true);
  }
});
