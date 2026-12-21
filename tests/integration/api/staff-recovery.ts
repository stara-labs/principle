import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type pg from 'pg';
import { correctStaffInvitation, issueStaffInvitation, resendStaffInvitation } from '../../../apps/api/src/staff-issue.ts';

type Session = { organizationId: string; sessionToken: string };

function outstandingSends(app: pg.Pool, sink: pg.Pool, home: Session, otherFirm: Session) {
  // Separate outstanding sends. Only the original sender sees its correlation.
  function held(session: Session, email: string) {
    const request = randomUUID();
    const reply = Promise.withResolvers<{ delivery: 'sent'; actionId: string }>();
    let calls = 0;
    let correlation = '';
    const issue = (caller = session) => issueStaffInvitation(app, sink, async (_email, _ref, actionId) => {
      calls++;
      correlation = actionId;
      return reply.promise;
    }, caller.sessionToken, session.organizationId, request, email);
    return { issue, calls: () => calls, id: () => correlation,
      confirm: (actionId = correlation) => reply.resolve({ delivery: 'sent', actionId }) };
  }
  const old = held(home, 'held@firm.example');
  const other = held(otherFirm, 'held@firm.example');
  const live = held(home, 'live@firm.example');
  return { old, other, live };
}

function recoveryQueries(db: pg.Pool) {
  const rows = async (sql: string, params: string[]) => (await db.query(sql, params)).rows;
  const confirmations = (id: string) => rows(`SELECT e.invitation_id, e.outcome
    FROM protected_audit.staff_issuance c
    JOIN protected_audit.staff_issuance e ON e.receipt_id = c.unknown_receipt_id
    WHERE e.action_id = $1`, [id]);
  const state = () => rows(`SELECT id, work_email, issued_at, expires_at, retired_at
    FROM firm_access.staff_invitations ORDER BY id`, []);
  const observe = (pool: pg.Pool, handle: string, id: string) =>
    pool.query("SELECT firm_access.finish_staff_send($1, 'sent', $2) AS result", [handle, id]);
  return { rows, confirmations, state, observe };
}

async function checkUnconfirmedAttempts(t: TestContext, db: pg.Pool, app: pg.Pool, sink: pg.Pool,
  home: Session, otherFirm: Session, queries: ReturnType<typeof recoveryQueries>) {
  const { old, other, live } = outstandingSends(app, sink, home, otherFirm);
  const [prior, foreign, current] = await Promise.all([old.issue(), other.issue(), live.issue()]);
  assert.ok(prior && foreign && current);
  for (const [index, status] of [prior, foreign, current].entries()) {
    await t.test('staff-recovery / unknown delivery ' + index, () => assert.equal(status.delivery, 'unknown'));
    await t.test('staff-recovery / safe status ' + index, () => assert.deepEqual(Object.keys(status).sort(), ['delivery', 'expiresAt', 'reference']));
  }
  assert.deepEqual(await live.issue(), current);
  assert.equal(await live.issue(otherFirm), null);
  assert.equal(await other.issue(home), null);
  assert.ok(old.id() && live.id() && other.id());

  const { rows, confirmations, observe } = queries;
  // The fixture owner can inspect private dispatch handles. Neither caller can.
  const [{ attempt_id: dispatch }] = await rows('SELECT attempt_id FROM firm_access.staff_actions WHERE id = $1',
    [live.id()]);
  await assert.rejects(observe(app, dispatch, live.id()), { code: '42501' });
  await assert.rejects(sink.query('SELECT FROM protected_audit.staff_issuance'), { code: '42501' });
  assert.equal((await observe(sink, dispatch, other.id())).rows[0].result, null);
  assert.equal((await observe(sink, dispatch, old.id())).rows[0].result, null);
  other.confirm(live.id()); // A foreign acknowledgment cannot resolve either attempt.
  assert.deepEqual(await other.issue(), foreign);
  assert.deepEqual(await live.issue(), current);

  await db.query(`ALTER TABLE protected_audit.staff_issuance
    ADD CONSTRAINT offline CHECK (outcome <> 'confirmed_sent') NOT VALID`);
  assert.equal((await observe(sink, dispatch, live.id())).rows[0].result, null);
  await db.query('ALTER TABLE protected_audit.staff_issuance DROP CONSTRAINT offline');
  assert.deepEqual(await live.issue(), current);
  assert.deepEqual(await confirmations(live.id()), []);
  return { old, other, live, prior, foreign, current, dispatch };
}

async function checkStaffRecovery(t: TestContext, db: pg.Pool, app: pg.Pool, sink: pg.Pool,
  home: Session, otherFirm: Session) {
  const queries = recoveryQueries(db);
  const { rows, state, observe, confirmations } = queries;
  const { old, other, live, prior, foreign, current, dispatch } =
    await checkUnconfirmedAttempts(t, db, app, sink, home, otherFirm, queries);
  const replacement = await correctStaffInvitation(app, sink, async () => 'failed',
    home.sessionToken, home.organizationId, randomUUID(), prior.reference, 'replacement2@firm.example');
  assert.ok(replacement && replacement.delivery === 'failed');
  const offers = await state();
  assert.ok(offers.find(row => row.id === prior.reference).retired_at);
  const replacementState = () => rows(`SELECT delivery, observed_at FROM firm_access.staff_actions
    WHERE invitation_id = $1`, [replacement.reference]);
  const untouched = await replacementState();
  old.confirm();
  live.confirm();
  for (const [attempt, status] of [[old, prior], [live, current]] as const) {
    for (let i = 0; !(await confirmations(attempt.id())).length; i++) {
      assert.ok(i < 100, 'expected protected confirmation');
      await delay(20);
    }
    assert.deepEqual(await attempt.issue(), { ...status, delivery: 'sent' });
    assert.deepEqual(await confirmations(attempt.id()), [{ invitation_id: status.reference, outcome: 'unknown' }]);
  }
  assert.equal((await observe(sink, dispatch, live.id())).rows[0].result, null);
  assert.equal((await confirmations(live.id())).length, 1);
  assert.deepEqual(await confirmations(other.id()), []);
  assert.deepEqual(await other.issue(), foreign);
  assert.equal(await resendStaffInvitation(app, sink, async () => 'sent',
    home.sessionToken, home.organizationId, randomUUID(), prior.reference), null);
  assert.deepEqual(await state(), offers);
  assert.deepEqual(await replacementState(), untouched);
  for (const [name, attempt] of Object.entries({ old, live, other })) {
    await t.test('staff-recovery / one attempt for ' + name, () => assert.equal(attempt.calls(), 1));
  }
}

export { checkStaffRecovery };
