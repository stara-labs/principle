import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Pool, PoolClient } from 'pg';
import type { DatabaseReadiness, SyntheticRecord } from '@prisma/client';

type RecordsSchema = {
  database_readiness: DatabaseReadiness;
  synthetic_records: SyntheticRecord;
};

// A changed TypeScript column, nullability or driver type must match the migrated catalog.
type Column<T> = {
  type: NonNullable<T> extends number ? 'integer' : NonNullable<T> extends string ? 'text' : never;
  nullable: null extends T ? true : false;
};

const expected = {
  database_readiness: { id: { type: 'integer', nullable: false } },
  synthetic_records: {
    key: { type: 'text', nullable: false },
    label: { type: 'text', nullable: false },
  },
} satisfies {
  [T in keyof RecordsSchema]: { [C in keyof RecordsSchema[T]]: Column<RecordsSchema[T][C]> };
};

async function columns(client: PoolClient) {
  const { rows } = await client.query(`
    SELECT table_name, column_name, data_type AS type, is_nullable = 'YES' AS nullable
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ANY($1::text[])`, [Object.keys(expected)]);
  return Object.fromEntries(Object.keys(expected).map(table => [table, Object.fromEntries(
    rows.filter(row => row.table_name === table)
      .map(row => [row.column_name, { type: row.type, nullable: row.nullable }]),
  )]));
}

async function checkRecordSchema(t: TestContext, pool: Pool) {
  const client = await pool.connect();
  try {
    assert.deepEqual(await columns(client), expected, 'migrated tables must match the typed record repository');
    for (const [name, change] of [
      ['nullability', 'ALTER TABLE public.synthetic_records ALTER COLUMN label DROP NOT NULL'],
      ['type', 'ALTER TABLE public.synthetic_records ALTER COLUMN label TYPE varchar'],
      ['name', 'ALTER TABLE public.synthetic_records RENAME COLUMN label TO old_label'],
    ]) {
      await client.query('BEGIN');
      try {
        await client.query(change);
        await t.test('record schema detects drift in column ' + name, async () =>
          assert.notDeepEqual(await columns(client), expected));
      } finally {
        await client.query('ROLLBACK');
      }
    }
  } finally {
    client.release(true);
  }
}

export { checkRecordSchema };
