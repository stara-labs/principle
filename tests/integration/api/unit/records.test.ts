import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import pg from 'pg';
import { createDatabase, databaseDeadlineMs, prepareDatabase, sampleRecordKey } from '../../../../apps/api/src/db.ts';

const record = [sampleRecordKey, 'Sample return'];
const ready = [[1]];

type Statement = { text: string; values: unknown[] };

function recordPool(t: TestContext, samples: unknown[][], readiness: unknown[][] = ready, idType: number = pg.types.builtins.INT4) {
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
  t.after(async () => {
    client.emit('end');
    await pool.end();
  });
  return { pool, calls, connect, release: client.release };
}

function fixture(t: TestContext, samples: unknown[][], readiness?: unknown[][], idType?: number) {
  const { pool, ...observations } = recordPool(t, samples, readiness, idType);
  return { db: createDatabase(pool), ...observations };
}

test('startup warms only the readiness model and cannot make a later read succeed', async t => {
  const rows = [[1]];
  const { pool, calls } = recordPool(t, [], rows);
  const db = await prepareDatabase(pool, () => pool.end());
  assert.equal(calls.length, 4, 'expected setup, timeout, one warmup read and commit before serving');
  await t.test('loads the readiness model', () => assert.match(calls[2].text, /database_readiness/));
  await t.test('retains the statement cap', () => assert.deepEqual(calls[1].values, [`${databaseDeadlineMs}ms`]));
  await t.test('completes the transaction', () => assert.equal(calls[3].text, 'COMMIT'));
  rows.length = 0;
  await t.test('fresh request rejects a missing row', () => assert.rejects(db.checkReadiness(), /readiness check failed/));
});

test('startup without a readiness row leaves subsequent reads recoverable', async t => {
  const rows: number[][] = [];
  const { pool, release } = recordPool(t, [], rows);
  const warning = t.mock.method(console, 'warn', () => {});
  const db = await prepareDatabase(pool, () => pool.end());
  await t.test('discards failed transaction', () => assert.deepEqual(release.mock.calls.map(call => call.arguments), [[true]]));
  await t.test('logs only a fixed warning', () =>
    assert.deepEqual(warning.mock.calls.map(call => call.arguments), [['Database warmup failed (read unavailable).']]));
  rows.push([1]);
  await t.test('recovers after migration', () => assert.doesNotReject(db.checkReadiness()));
});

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
