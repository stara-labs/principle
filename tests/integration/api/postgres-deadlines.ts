import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type pg from 'pg';
import { ciToleranceMs, expectJson, sharedDeadlineMs, unavailable } from '../fixtures/postgres/api.ts';

// Identify actual blocked reads regardless of how a query builder quotes names.
const readinessWaiters = `FROM pg_stat_activity a
  WHERE a.datname = current_database() AND $1::integer = ANY(pg_blocking_pids(a.pid))
    AND EXISTS (SELECT FROM pg_locks l WHERE l.pid = a.pid AND l.locktype = 'relation'
      AND l.relation = 'public.database_readiness'::regclass
      AND l.mode = 'AccessShareLock' AND NOT l.granted)`;

// Keep the readiness table locked until every request and observer has settled.
async function joinRequests(requests: Promise<void>[]) {
  for (const result of await Promise.allSettled(requests)) {
    if (result.status === 'rejected') throw result.reason;
  }
}

async function checkDisconnectedReads(pool: pg.Pool, origin: string) {
  const locker = await pool.connect();
  let discardLocker = true;
  try {
    await locker.query('BEGIN');
    const { rows: [blocker] } = await locker.query('SELECT pg_backend_pid() AS pid');
    await locker.query('LOCK TABLE public.database_readiness IN ACCESS EXCLUSIVE MODE');
    const started = performance.now();
    await joinRequests([
      expectJson(origin, '/health/ready', 503, unavailable),
      expectJson(origin, '/api/records/sample-return', 503, unavailable),
      disconnectWaiters(pool, blocker.pid, started),
    ]);
    await expectJson(origin, '/health', 200, { status: 'ok' });
  } finally {
    try {
      await locker.query('ROLLBACK');
      discardLocker = false;
    } finally {
      locker.release(discardLocker);
    }
  }
  await expectJson(origin, '/health/ready', 200, { status: 'ok' });
  await expectJson(origin, '/api/records/sample-return', 200, { key: 'sample-return', label: 'Sample return' });
}

async function disconnectWaiters(pool: pg.Pool, blocker: number, started: number) {
  const terminated = new Set<number>();
  while (terminated.size < 2 && performance.now() - started < sharedDeadlineMs) {
    const { rows } = await pool.query<{ pid: number; stopped: boolean }>(`
      SELECT pid, pg_terminate_backend(pid) AS stopped ${readinessWaiters}`, [blocker]);
    for (const row of rows) {
      if (row.stopped) terminated.add(row.pid);
    }
    if (terminated.size < 2) await delay(10);
  }
  assert.equal(terminated.size, 2, 'both API queries must be disconnected while blocked');
}

type BlockedQueries = () => Promise<{ pid: number }[]>;

async function checkQueuedRequest(t: TestContext, origin: string, pool: pg.Pool,
  blockedQueries: BlockedQueries, started: number) {
  let occupied = await blockedQueries();
  while (occupied.length < 4 && performance.now() - started < 200) {
    await delay(10);
    occupied = await blockedQueries();
  }
  assert.equal(occupied.length, 4, 'all four API pool slots must be occupied before the next request');
  const originalPids = new Set(occupied.map(({ pid }) => pid));

  const queuedAt = performance.now();
  const response = expectJson(origin, '/api/records/sample-return', 503, unavailable).then(() => {
    const elapsed = performance.now() - queuedAt;
    t.diagnostic(`Queued and blocked database HTTP response completed in ${elapsed.toFixed(1)} ms`);
    assert.ok(elapsed < sharedDeadlineMs + ciToleranceMs,
      'pool acquisition and the blocked query must share one HTTP deadline');
  });
  const releaseSlotAndObserveQuery = async () => {
    await delay(350);
    const stillOccupied = await blockedQueries();
    assert.equal(stillOccupied.filter(({ pid }) => originalPids.has(pid)).length, 4,
      'the pool must stay occupied during the queue wait');
    const { rows: [terminated] } = await pool.query<{ stopped: boolean }>(
      'SELECT pg_terminate_backend($1::integer) AS stopped', [occupied[0].pid]);
    assert.equal(terminated.stopped, true);
    while (performance.now() - queuedAt < sharedDeadlineMs) {
      if ((await blockedQueries()).some(({ pid }) => !originalPids.has(pid))) return;
      await delay(10);
    }
    assert.fail('the queued request must acquire a client and reach the table lock before its deadline');
  };
  await joinRequests([response, releaseSlotAndObserveQuery()]);
}

async function checkSharedDeadline(t: TestContext, pool: pg.Pool, origin: string) {
  const locker = await pool.connect();
  let discardLocker = true;
  try {
    await locker.query('BEGIN');
    await locker.query('LOCK TABLE public.database_readiness IN ACCESS EXCLUSIVE MODE');
    const { rows: [blocker] } = await locker.query('SELECT pg_backend_pid() AS pid');
    const blockedQueries = async () => {
      const { rows } = await pool.query<{ pid: number }>(`SELECT pid ${readinessWaiters}`, [blocker.pid]);
      return rows;
    };
    const started = performance.now();
    const occupyingRequests = Array.from({ length: 4 }, () =>
      expectJson(origin, '/health/ready', 503, unavailable));
    await joinRequests([
      ...occupyingRequests,
      expectJson(origin, '/health', 200, { status: 'ok' }),
      checkQueuedRequest(t, origin, pool, blockedQueries, started),
    ]);
    const cleanupDeadline = performance.now() + ciToleranceMs;
    let blocked = await blockedQueries();
    while (blocked.length > 0 && performance.now() < cleanupDeadline) {
      await delay(10);
      blocked = await blockedQueries();
    }
    assert.deepEqual(blocked, [], 'timed-out API statements must stop waiting while the table lock is held');
  } finally {
    try {
      await locker.query('ROLLBACK');
      discardLocker = false;
    } finally {
      locker.release(discardLocker);
    }
  }
}

// The observer must release the readiness table lock before the four HTTP reads finish.
async function checkPoolRecovery(pool: pg.Pool, origin: string) {
  const recoveryLocker = await pool.connect();
  let discardRecoveryLocker = true;
  try {
    await recoveryLocker.query('BEGIN');
    const { rows: [blocker] } = await recoveryLocker.query('SELECT pg_backend_pid() AS pid');
    await recoveryLocker.query('LOCK TABLE public.database_readiness IN ACCESS EXCLUSIVE MODE');
    const started = performance.now();
    const observeRecovery = async () => {
      try {
        while (performance.now() - started < 600) {
          const { rowCount } = await pool.query(`
            SELECT DISTINCT pid ${readinessWaiters}`, [blocker.pid]);
          if (rowCount === 4) return;
          await delay(10);
        }
        assert.fail('all four API pool clients must query concurrently after the timeout batch');
      } finally {
        await recoveryLocker.query('ROLLBACK');
        discardRecoveryLocker = false;
      }
    };
    await joinRequests([
      ...Array.from({ length: 3 }, () => expectJson(origin, '/health/ready', 200, { status: 'ok' })),
      expectJson(origin, '/api/records/sample-return', 200, { key: 'sample-return', label: 'Sample return' }),
      observeRecovery(),
    ]);
  } finally {
    recoveryLocker.release(discardRecoveryLocker);
  }
}

export { checkDisconnectedReads, checkPoolRecovery, checkSharedDeadline };
