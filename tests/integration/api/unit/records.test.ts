import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import pg from 'pg';
import { createDatabase, requiredSchemaVersion, sampleRecordKey } from '../../../../apps/api/src/db.ts';

const ledger = { version: requiredSchemaVersion };
const record = { ...ledger, key: sampleRecordKey, label: 'Sample return' };

function fixture(t: TestContext, rows: unknown[]) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const client = Object.assign(new EventEmitter(), {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      return { rows };
    },
    release: t.mock.fn(),
  });
  const pool = new pg.Pool();
  const connect = t.mock.method(pool, 'connect', async () => client);
  const db = createDatabase(pool);
  t.after(() => db.close());
  return { db, calls, connect, release: client.release };
}

for (const [name, rows] of [
  ['no ledger', []],
  ['duplicate record', [record, record]],
  ['incorrect version', [{ ...record, version: 2 }]],
  ['string version', [{ ...record, version: '1' }]],
  ['unexpected key', [{ ...record, key: 'other' }]],
  ['missing key', [{ ...record, key: null }]],
  ['missing label', [{ ...record, label: null }]],
  ['invalid label', [{ ...record, label: 1 }]],
] as const) {
  test('record read rejects ' + name, async t => {
    const { db } = fixture(t, [...rows]);
    await assert.rejects(db.readSample());
  });
}

test('a valid ledger without a sample returns null', async t => {
  const { db } = fixture(t, [{ ...ledger, key: null, label: null }]);
  assert.equal(await db.readSample(), null);
});

test('readiness rejects an unexpected ledger version', async t => {
  const { db } = fixture(t, [{ version: 2 }]);
  await assert.rejects(db.checkReadiness(), /Required database migration/);
});

for (const action of ['checkReadiness', 'readSample'] as const) {
  test(action + ' / one checked-out client', async t => {
    const { db, calls, connect, release } = fixture(t, [action === 'readSample' ? record : ledger]);
    const result = await db[action]();
    assert.equal(calls.length, 4, 'begin, timeout, single read and commit required');
    await t.test('acquires once', () => assert.equal(connect.mock.callCount(), 1));
    await t.test('returns the healthy client once', () => assert.deepEqual(release.mock.calls.map(call => call.arguments), [[false]]));
    await t.test('begins read only', () => assert.equal(calls[0].sql, 'BEGIN READ ONLY'));
    await t.test('sets local statement budget', () => assert.match(calls[1].sql, /statement_timeout/));
    await t.test('commits after read', () => assert.equal(calls[3].sql, 'COMMIT'));
    await t.test('binds the version', () => assert.ok(calls[2].values.includes(requiredSchemaVersion)));
    if (action === 'readSample') {
      await t.test('binds the key', () => assert.ok(calls[2].values.includes(sampleRecordKey)));
      await t.test('returns only the sample', () => assert.deepEqual(result, { key: sampleRecordKey, label: 'Sample return' }));
    } else {
      await t.test('does not read sample data', () => assert.doesNotMatch(calls[2].sql, /synthetic_records/));
    }
  });
}
