import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import type pg from 'pg';
import { continueSession, sessionTime, withFirmAccess } from '../../../apps/api/private/request-guard.ts';

const hour = 3_600_000;

export async function checkSessionTime(db: pg.Pool, service: pg.Pool,
  session: { sessionToken: string; membershipId: string }, foreign: string) {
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
  const denied = async (token: string) => {
    assert.equal(await resume(token), null);
    assert.equal(await poll(token), null);
    assert.equal(await read(token), null);
  };
  // Temporarily substitute only the post-lock clock sample in this disposable database.
  const { rows: [{ definition }] } = await db.query(`SELECT pg_get_functiondef(
    'firm_access.checked_session(bytea,text,uuid,boolean)'::regprocedure) AS definition`);
  const sample = 'checked_at := clock_timestamp();';
  assert.equal(definition.split(sample).length, 2);
  const clock = await readFile(new URL('../fixtures/session/clock.sql', import.meta.url), 'utf8');
  await db.query(clock);
  await db.query(definition.replace(sample, 'checked_at := (SELECT instant FROM firm_access.fixture_clock);'));
  await at(0);
  const idle = await copy();
  const active = await copy();
  const revoked = await copy();
  await assert.rejects(service.query("SELECT * FROM firm_access.checked_session($1,'session-time',$2,true)",
    [digest(idle), member]), { code: '42501' });
  assert.equal(await poll(idle), null);
  await db.query('GRANT EXECUTE ON FUNCTION firm_access.session_time(bytea,uuid) TO request_reader');
  assert.deepEqual(await poll(idle), { remainingMs: hour, deadline: 'idle' });
  await at(hour / 2);
  assert.equal(await resume(idle), null);
  await db.query('GRANT EXECUTE ON FUNCTION firm_access.continue_session(bytea,uuid) TO request_reader');
  assert.equal(await continueSession(service, idle, foreign), null);
  assert.equal(await sessionTime(service, idle, foreign), null);
  assert.deepEqual(await poll(idle), { remainingMs: hour / 2, deadline: 'idle' });
  assert.equal(await read(idle), true);
  await at(hour - 1);
  assert.deepEqual(await poll(idle), { remainingMs: 1, deadline: 'idle' });
  assert.deepEqual(await resume(active), { remainingMs: hour, deadline: 'idle' });

  // Observe real contention before committing revocation or crossing the idle deadline.
  const waitForContinue = async (token: string, revoke: boolean) => {
    const blocker = await db.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query(revoke
        ? 'UPDATE firm_access.sessions SET revoked_at = now() WHERE token_hash = $1'
        : 'SELECT FROM firm_access.sessions WHERE token_hash = $1 FOR UPDATE', [digest(token)]);
      const pending = resume(token);
      for (let i = 0; ; i++) {
        const wait = await db.query(`SELECT FROM pg_stat_activity WHERE usename = 'request_reader'
          AND wait_event_type = 'Lock' AND query LIKE '%firm_access.continue_session(%'`);
        if (wait.rowCount) break;
        assert.ok(i < 100, 'expected Continue to wait for session lock');
        await delay(20);
      }
      if (!revoke) await at(hour);
      await blocker.query('COMMIT');
      assert.equal(await pending, null);
      await denied(token);
    } finally {
      blocker.release(true);
    }
  };
  await waitForContinue(revoked, true);
  await waitForContinue(idle, false);
  for (let i = 2; i <= 7; i++) {
    await at(i * (hour - 1));
    assert.deepEqual(await resume(active), { remainingMs: hour, deadline: 'idle' });
  }
  // Both callers request more than the time left. The second sees the absolute tie.
  await at(7 * hour + 1);
  const attempts = await Promise.all([resume(active), resume(active)]);
  assert.deepEqual(attempts.filter(Boolean), [{ remainingMs: hour - 1, deadline: 'absolute' }]);
  assert.equal(attempts.filter(result => result === null).length, 1);
  const persisted = await db.query(`SELECT idle_until = hard_until AS capped,
    hard_until = started_at + interval '8 hours' AS fixed FROM firm_access.sessions WHERE token_hash = $1`,
    [digest(active)]);
  assert.deepEqual(persisted.rows, [{ capped: true, fixed: true }]);
  await at(8 * hour - 1);
  assert.equal(await resume(active), null);
  assert.deepEqual(await poll(active), { remainingMs: 1, deadline: 'absolute' });
  assert.equal(await read(active), true);
  await at(8 * hour);
  await denied(active);
  await at(8 * hour + 1);
  await denied(active);
  await denied(idle);
  await db.query(definition);
  await db.query('DROP TABLE firm_access.fixture_clock');
  const liveClock = await resume(await copy());
  assert.equal(liveClock?.deadline, 'idle');
}
