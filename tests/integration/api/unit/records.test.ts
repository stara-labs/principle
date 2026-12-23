import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import pg from 'pg';
import { createDatabase, sampleRecordKey } from '../../../../apps/api/src/db.ts';

const record = [sampleRecordKey, 'Sample return'];
const ready = [[1]];

type Statement = { text: string; values: unknown[] };

function fixture(t: TestContext, samples: unknown[][], readiness: unknown[][] = ready, idType: number = pg.types.builtins.INT4) {
  const calls: Statement[] = [];
  const client = Object.assign(new EventEmitter(), {
    query: async (sql: string | Statement, values: unknown[] = []) => {
      if (typeof sql === 'string') {
        calls.push({ text: sql, values });
        return;
      }
      calls.push(sql);
      // PrismaPg requests pg's array mode, with a type OID per selected column.
      if (sql.text.includes('database_readiness')) {
        return { fields: [{ name: 'id', dataTypeID: idType }], rows: readiness };
      }
      return {
        fields: [{ name: 'key', dataTypeID: pg.types.builtins.TEXT }, { name: 'label', dataTypeID: pg.types.builtins.TEXT }],
        rows: samples,
      };
    },
    release: t.mock.fn(),
  });
  const pool = new pg.Pool();
  const connect = t.mock.method(pool, 'connect', async () => client);
  const db = createDatabase(pool);
  t.after(async () => {
    client.emit('end');
    await db.close();
  });
  return { db, calls, connect, release: client.release };
}

for (const [name, rows] of [
  ['no readiness row', []],
  ['duplicate readiness row', [[1], [1]]],
  ['unexpected readiness id', [[2]]],
  ['missing readiness id', [[null]]],
] satisfies [string, unknown[][]][]) {
  for (const action of ['checkReadiness', 'readSample'] as const) {
    test(action + ' rejects ' + name, async t => {
      const { db } = fixture(t, [record], rows);
      await assert.rejects(db[action]());
    });
  }
}

for (const [name, rows] of [
  ['duplicate record', [record, record]],
  ['unexpected key', [['other', 'Sample return']]],
  ['missing key', [[null, 'Sample return']]],
  ['missing label', [[sampleRecordKey, null]]],
  ['invalid label', [[sampleRecordKey, 1]]],
] satisfies [string, unknown[][]][]) {
  test('record read rejects ' + name, async t => {
    const { db } = fixture(t, rows);
    await assert.rejects(db.readSample());
  });
}

test('readiness rejects bigint before the Prisma model can narrow it to Int', async t => {
  const { db } = fixture(t, [record], [['1']], pg.types.builtins.INT8);
  await assert.rejects(db.checkReadiness(), /Unexpected record column type/);
});

test('a ready database without a sample returns null', async t => {
  const { db } = fixture(t, []);
  assert.equal(await db.readSample(), null);
});

for (const action of ['checkReadiness', 'readSample'] as const) {
  test(action + ' / one checked-out client', async t => {
    const { db, calls, connect, release } = fixture(t, [record]);
    const result = await db[action]();
    const expectedCommands = action === 'readSample' ? 5 : 4;
    assert.equal(calls.length, expectedCommands, 'expected transaction, budget, model reads and commit');
    await t.test('acquires once', () => assert.equal(connect.mock.callCount(), 1));
    await t.test('returns the healthy client once', () => assert.deepEqual(release.mock.calls.map(call => call.arguments), [[false]]));
    await t.test('uses a single read-only snapshot', () =>
      assert.equal(calls[0].text, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'));
    await t.test('sets local statement budget', () => assert.match(calls[1].text, /statement_timeout/));
    await t.test('commits after read', () => assert.equal(calls.at(-1)?.text, 'COMMIT'));
    await t.test('binds readiness id', () => assert.ok(calls[2].values.includes(1)));
    if (action === 'readSample') {
      await t.test('binds the key', () => assert.ok(calls[3].values.includes(sampleRecordKey)));
      await t.test('returns only the sample', () => assert.deepEqual(result, { key: sampleRecordKey, label: 'Sample return' }));
    } else {
      await t.test('does not read sample data', () => assert.doesNotMatch(calls[2].text, /synthetic_records/));
    }
  });
}
