import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { Pool, PoolClient } from 'pg';

// Hold a real completed statement uncommitted and observe the second
// backend waiting for it. Never infer ordering from timers or response order.
async function ordered<A, B>(db: Pool, first: Pool, second: Pool,
  before: (client: PoolClient) => Promise<A>, after: (client: PoolClient) => Promise<B>,
  whileBlocked?: (leader: PoolClient) => Promise<void>) {
  const leader = await first.connect();
  try {
    const waiter = await second.connect();
    try {
      const pid = async (client: PoolClient) => (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      const ids = await Promise.all([pid(leader), pid(waiter)]);
      await leader.query('BEGIN');
      const result = await before(leader);
      const waiting = after(waiter);
      void waiting.catch(() => {}); // Joined below after releasing the lock.
      try {
        const deadline = performance.now() + 5000;
        while (!(await db.query('SELECT $1::int = ANY(pg_blocking_pids($2)) AS blocked', ids)).rows[0].blocked) {
          if (performance.now() > deadline) assert.fail('race / second backend did not reach the first transaction');
          await delay(10);
        }
        await whileBlocked?.(leader);
        await leader.query('COMMIT');
        return [result, await waiting] as const;
      } finally {
        await leader.query('ROLLBACK');
        await Promise.allSettled([waiting]);
      }
    } finally {
      waiter.release(true);
    }
  } finally {
    leader.release(true);
  }
}

export { ordered };
