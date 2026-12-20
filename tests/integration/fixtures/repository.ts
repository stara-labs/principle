import type { TestContext } from 'node:test';
import pg from 'pg';

// Synthetic driver responses only. Integration tests exercise the real SQL separately.
function returnedRows(t: TestContext, rows: readonly unknown[]) {
  const pool = new pg.Pool();
  t.after(() => pool.end());
  t.mock.method(pool, 'query', async () => ({ rows }));
  return pool;
}

export { returnedRows };
