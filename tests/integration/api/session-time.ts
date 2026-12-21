import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import type pg from 'pg';
import { continueSession, sessionTime, withFirmAccess } from '../../../apps/api/src/request-guard.ts';

const hourMs = 3_600_000;

function sessionTimeline(t: TestContext, db: pg.Pool, service: pg.Pool,
  session: { sessionToken: string; membershipId: string }) {
  const member = session.membershipId;
  const digest = (token: string) => createHash('sha256').update(token).digest();
  const original = digest(session.sessionToken);
  const at = (ms: number) => db.query(`UPDATE firm_access.fixture_clock SET instant =
    (SELECT started_at FROM firm_access.sessions WHERE token_hash = $1) + $2 * interval '1 millisecond'`, [original, ms]);
  // Give each timeline an independent handle with the actual activation deadlines.
  async function copy() {
    const token = randomBytes(32).toString('base64url');
    await db.query(`INSERT INTO firm_access.sessions (token_hash, organization_id, membership_id, started_at, idle_until, hard_until)
      SELECT $1, organization_id, membership_id, started_at, idle_until, hard_until
      FROM firm_access.sessions WHERE token_hash = $2`, [digest(token), original]);
    return token;
  }
  const poll = (token: string) => sessionTime(service, token, member);
  const resume = (token: string) => continueSession(service, token, member);
  const read = (token: string) => withFirmAccess(service, token, 'read-own-profile', member, async () => true);
  const denied = async (token: string, scenario: string) => {
    const resumeResult = await resume(token);
    await t.test(scenario + ' denies resume', () => assert.equal(resumeResult, null));
    const pollResult = await poll(token);
    await t.test(scenario + ' denies poll', () => assert.equal(pollResult, null));
    const readResult = await read(token);
    await t.test(scenario + ' denies read', () => assert.equal(readResult, null));
  };
  return { at, copy, digest, member, poll, read, resume, denied, db, service };
}

type Timeline = ReturnType<typeof sessionTimeline>;

async function checkReadAndContinue(timeline: Timeline, foreign: string) {
  const { at, copy, digest, member, poll, read, resume, service, db } = timeline;
  await at(0);
  const idle = await copy();
  const active = await copy();
  const revoked = await copy();
  await assert.rejects(service.query("SELECT * FROM firm_access.checked_session($1,'session-time',$2,true)",
    [digest(idle), member]), { code: '42501' });
  assert.equal(await poll(idle), null);
  await db.query('GRANT EXECUTE ON FUNCTION firm_access.session_time(bytea,uuid) TO request_reader');
  assert.deepEqual(await poll(idle), { remainingMs: hourMs, deadline: 'idle' });
  await at(hourMs / 2);
  assert.equal(await resume(idle), null);
  await db.query('GRANT EXECUTE ON FUNCTION firm_access.continue_session(bytea,uuid) TO request_reader');
  assert.equal(await continueSession(service, idle, foreign), null);
  assert.equal(await sessionTime(service, idle, foreign), null);
  assert.deepEqual(await poll(idle), { remainingMs: hourMs / 2, deadline: 'idle' });
  assert.equal(await read(idle), true);
  await at(hourMs - 1);
  assert.deepEqual(await poll(idle), { remainingMs: 1, deadline: 'idle' });
  assert.deepEqual(await resume(active), { remainingMs: hourMs, deadline: 'idle' });
  return { idle, active, revoked };
}

// Observe real contention before committing revocation or crossing the idle deadline.
async function waitForContinue(timeline: Timeline, token: string, reason: 'revoked' | 'idle deadline') {
  const { db, resume, denied, digest, at } = timeline;
  const revoke = reason === 'revoked';
  const blocker = await db.connect();
  let waiting: Promise<unknown> | undefined;
  try {
    await blocker.query('BEGIN');
    await blocker.query(revoke
      ? 'UPDATE firm_access.sessions SET revoked_at = now() WHERE token_hash = $1'
      : 'SELECT FROM firm_access.sessions WHERE token_hash = $1 FOR UPDATE', [digest(token)]);
    const pending = resume(token);
    waiting = Promise.allSettled([pending]);
    for (let i = 0; ; i++) {
      const wait = await db.query(`SELECT FROM pg_stat_activity WHERE usename = 'request_reader'
        AND wait_event_type = 'Lock' AND query LIKE '%firm_access.continue_session(%'`);
      if (wait.rowCount) break;
      assert.ok(i < 100, 'expected Continue to wait for session lock');
      await delay(20);
    }
    if (!revoke) await at(hourMs);
    await blocker.query('COMMIT');
    assert.equal(await pending, null);
    await denied(token, reason);
  } finally {
    blocker.release(true);
    await waiting;
  }
}

async function checkAbsoluteLimit(t: TestContext, timeline: Timeline, active: string, idle: string) {
  const { at, resume, digest, db, read, poll, denied } = timeline;
  for (let i = 2; i <= 7; i++) {
    await at(i * (hourMs - 1));
    assert.deepEqual(await resume(active), { remainingMs: hourMs, deadline: 'idle' });
  }
  // Both callers request more than the time left. The second sees the absolute tie.
  await at(7 * hourMs + 1);
  const attempts = await Promise.all([resume(active), resume(active)]);
  await t.test('session-time / one continuation', () => assert.deepEqual(attempts.filter(Boolean), [{ remainingMs: hourMs - 1, deadline: 'absolute' }]));
  await t.test('session-time / losers denied', () => assert.equal(attempts.filter(result => result === null).length, 1));
  const persisted = await db.query(`SELECT idle_until = hard_until AS capped,
    hard_until = started_at + interval '8 hours' AS fixed FROM firm_access.sessions WHERE token_hash = $1`,
    [digest(active)]);
  await t.test('session-time / absolute cap persisted', () => assert.deepEqual(persisted.rows, [{ capped: true, fixed: true }]));
  await at(8 * hourMs - 1);
  assert.equal(await resume(active), null);
  assert.deepEqual(await poll(active), { remainingMs: 1, deadline: 'absolute' });
  assert.equal(await read(active), true);
  await at(8 * hourMs);
  await denied(active, 'absolute deadline');
  await at(8 * hourMs + 1);
  await denied(active, 'after absolute expiry');
  await denied(idle, 'after idle expiry');
}

async function checkSessionTime(t: TestContext, db: pg.Pool, service: pg.Pool,
  session: { sessionToken: string; membershipId: string }, foreign: string) {
  const timeline = sessionTimeline(t, db, service, session);
  // Temporarily substitute only the post-lock clock sample in this disposable database.
  const { rows: [{ definition }] } = await db.query(`SELECT pg_get_functiondef(
    'firm_access.checked_session(bytea,text,uuid,boolean)'::regprocedure) AS definition`);
  const sample = 'checked_at := clock_timestamp();';
  assert.equal(definition.split(sample).length, 2, 'fixture requires exactly one post-lock clock sample');
  const clock = await readFile(new URL('../fixtures/session/clock.sql', import.meta.url), 'utf8');
  await db.query(clock);
  try {
    await db.query(definition.replace(sample, 'checked_at := (SELECT instant FROM firm_access.fixture_clock);'));
    const { idle, active, revoked } = await checkReadAndContinue(timeline, foreign);
    await waitForContinue(timeline, revoked, 'revoked');
    await waitForContinue(timeline, idle, 'idle deadline');
    await checkAbsoluteLimit(t, timeline, active, idle);
  } finally {
    await db.query(definition);
    await db.query('DROP TABLE firm_access.fixture_clock');
  }
  const liveClock = await timeline.resume(await timeline.copy());
  await t.test('session-time / live idle limit', () => assert.equal(liveClock?.deadline, 'idle'));
}

export { checkSessionTime };
