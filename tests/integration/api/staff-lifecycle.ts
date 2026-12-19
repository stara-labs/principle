import { isDeepStrictEqual } from 'node:util';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import {
  cancelStaffInvitation, correctStaffInvitation, issueStaffInvitation, resendStaffInvitation,
} from '../../../apps/api/src/staff-issue.ts';

type Session = { organizationId: string; membershipId: string; sessionToken: string };

export async function checkStaffLifecycle(t: TestContext, db: pg.Pool, app: pg.Pool, sink: pg.Pool, a: Session, b: Session) {
  const token = a.sessionToken;
  const firm = a.organizationId;
  const deliveries: string[] = [];
  const send = async (email: string) => { deliveries.push(email); return 'sent' as const; };
  const issue = (email: string) => issueStaffInvitation(app, sink, send, token, firm, randomUUID(), email);
  const resend = (ref: string, key: string = randomUUID()) =>
    resendStaffInvitation(app, sink, send, token, firm, key, ref);
  const cancel = (ref: string, key: string = randomUUID()) => cancelStaffInvitation(app, token, firm, key, ref);
  const correct = (ref: string, email: string, key: string = randomUUID()) =>
    correctStaffInvitation(app, sink, send, token, firm, key, ref, email);
  const offer = async (ref: string) => (await db.query(`SELECT work_email, issued_at, expires_at, retired_at
    FROM firm_access.staff_invitations WHERE id = $1`, [ref])).rows[0];
  const evidence = async (ref: string) => (await db.query(`SELECT operation, outcome, action_id, target_id, actor_id
    FROM protected_audit.staff_issuance WHERE invitation_id = $1 ORDER BY occurred_at, receipt_id`, [ref])).rows;

  const first = await issue('staff.one@firm.example');
  assert.ok(first);
  const ref = first.reference;
  const before = await offer(ref);
  const retry = randomUUID();
  const pair = await Promise.all([resend(ref, retry), resend(ref, retry)]);
  assert.ok(pair.every(row => row?.reference === ref));
  assert.deepEqual(await resend(ref, retry), first);
  assert.deepEqual(await offer(ref), before);
  await t.test('staff-lifecycle / same offer deliveries', () => assert.equal(isDeepStrictEqual(deliveries, ['staff.one@firm.example', 'staff.one@firm.example']), true));
  const attempts = (await evidence(ref)).filter(row => row.operation === 'resend');
  await t.test('staff-lifecycle / one shared action ID', () => assert.equal(new Set(attempts.map(row => row.action_id)).size, 1));
  await t.test('staff-lifecycle / attempt outcomes', () => assert.deepEqual(attempts.map(row => row.outcome).sort(), ['replayed', 'replayed', 'resend_requested', 'sent']));
  assert.equal(await cancel(ref, retry), null);
  assert.equal(await correct(ref, 'staff.one@firm.example'), null);
  assert.equal(await correct(ref, 'bad address'), null);
  for (const target of [ref, randomUUID()]) {
    const other = [b.sessionToken, b.organizationId, randomUUID(), target] as const;
    assert.equal(await cancelStaffInvitation(app, ...other), null);
    assert.equal(await resendStaffInvitation(app, sink, send, ...other), null);
    assert.equal(await correctStaffInvitation(app, sink, send, ...other, 'other@firm.example'), null);
  }
  assert.deepEqual(await offer(ref), before);

  // Only this disposable fixture can model an ordinary staff role.
  await db.query('ALTER TABLE firm_access.memberships DROP CONSTRAINT memberships_role_check');
  await db.query("UPDATE firm_access.memberships SET role = 'member' WHERE id = $1", [a.membershipId]);
  assert.equal(await cancel(ref), null);
  assert.equal(await resend(ref), null);
  assert.equal(await correct(ref, 'other@firm.example'), null);
  await db.query("UPDATE firm_access.memberships SET role = 'administrator' WHERE id = $1", [a.membershipId]);
  await db.query("ALTER TABLE firm_access.memberships ADD CONSTRAINT memberships_role_check CHECK (role = 'administrator')");
  const denials = await db.query(`SELECT operation FROM protected_audit.staff_issuance
    WHERE outcome = 'denied' AND reason = 'authority' AND actor_role = 'member'
      AND actor_id = $1 AND operation <> 'issue' ORDER BY operation`, [a.membershipId]);
  await t.test('staff-lifecycle / denied actions', () => assert.deepEqual(denials.rows.map(row => row.operation), ['cancel', 'correct', 'resend']));
  assert.deepEqual(await offer(ref), before);

  // Correction and its two-offer receipt must commit together.
  await db.query(`ALTER TABLE protected_audit.staff_issuance ADD CONSTRAINT no_correction
    CHECK (outcome <> 'corrected') NOT VALID`);
  assert.equal(await correct(ref, 'fixed@firm.example'), null);
  assert.deepEqual(await offer(ref), before);
  await db.query('ALTER TABLE protected_audit.staff_issuance DROP CONSTRAINT no_correction');
  const key = randomUUID();
  const corrections = await Promise.all([correct(ref, 'fixed@firm.example', key),
    correct(ref, 'fixed@firm.example', key)]);
  const fixed = await correct(ref, 'fixed@firm.example', key);
  assert.ok(fixed && fixed.reference !== ref);
  assert.ok(corrections.every(row => row?.reference === fixed.reference));
  assert.equal(await correct(ref, 'different@firm.example', key), null);
  await t.test('staff-lifecycle / one corrected delivery', () => assert.equal(deliveries.filter(email => email === 'fixed@firm.example').length, 1));
  const old = await offer(ref);
  assert.ok(old.retired_at);
  await t.test('staff-lifecycle / retirement preserves original offer fields', () => assert.deepEqual(old, { ...before, retired_at: old.retired_at }));
  assert.equal(await resend(ref), null);
  assert.equal((await evidence(fixed.reference)).filter(row => row.outcome === 'corrected'
    && row.target_id === ref && row.actor_id === a.membershipId).length, 1);

  const race = await issue('race@firm.example');
  assert.ok(race);
  const [cancelledFirst, correctedFirst] = await Promise.all([
    cancel(race.reference), correct(race.reference, 'winner@firm.example'),
  ]);
  await t.test('staff-lifecycle / one cancellation or correction winner', () => assert.equal(Number(Boolean(cancelledFirst)) + Number(Boolean(correctedFirst)), 1));
  assert.ok((await offer(race.reference)).retired_at);
  await t.test('staff-lifecycle / no competing send', () => assert.equal(deliveries.filter(email => email === 'winner@firm.example').length, correctedFirst ? 1 : 0));

  // Hold the first delivery outside the committed transaction. The sender
  // observes cancellation only indirectly, through the independent commands.
  const started = Promise.withResolvers<string>();
  const delayed = Promise.withResolvers<'sent'>();
  const held = issueStaffInvitation(app, sink, async (_email, id) => {
    started.resolve(id);
    return delayed.promise;
  }, token, firm, randomUUID(), 'prior@firm.example');
  const prior = await Promise.race([started.promise, held.then(() => null)]);
  assert.ok(prior);
  const original = await offer(prior);
  const cancelKey = randomUUID();
  assert.deepEqual(await Promise.all([cancel(prior, cancelKey), cancel(prior, cancelKey)]), [true, true]);
  const cancelled = await offer(prior);
  assert.ok(cancelled.retired_at);
  await t.test('staff-lifecycle / retirement preserves fields', () => assert.deepEqual(cancelled, { ...original, retired_at: cancelled.retired_at }));
  const next = await issue('replacement@firm.example');
  assert.ok(next && next.delivery === 'sent');
  const replacement = await offer(next.reference);
  const receipts = await evidence(next.reference);
  delayed.resolve('sent');
  assert.equal((await held)?.delivery, 'sent');
  const duplicate = await db.query(`SELECT firm_access.finish_staff_send(attempt_id, 'sent') AS result
    FROM firm_access.staff_actions WHERE invitation_id = $1 AND operation = 'issue'`, [prior]);
  await t.test('staff-lifecycle / duplicate result', () => assert.deepEqual(duplicate.rows, [{ result: null }]));
  assert.deepEqual(await offer(prior), cancelled);
  assert.deepEqual(await offer(next.reference), replacement);
  assert.deepEqual(await evidence(next.reference), receipts);
  assert.deepEqual((await evidence(prior)).map(row => row.outcome).sort(), ['cancelled', 'created', 'replayed', 'sent']);
  assert.equal(await resend(prior), null);

  // The real sender timeout is uncertain. No automatic redispatch or fresh
  // resend while unresolved, including after the late callback completes.
  const late = Promise.withResolvers<'sent'>();
  let calls = 0;
  const timeoutKey = randomUUID();
  const timed = () => resendStaffInvitation(app, sink, () => { calls++; return late.promise; },
    token, firm, timeoutKey, next.reference);
  const uncertain = await timed();
  await t.test('staff-lifecycle / timeout unknown', () => assert.equal(uncertain?.delivery, 'unknown'));
  late.resolve('sent');
  assert.deepEqual(await timed(), uncertain);
  assert.equal(await resend(next.reference), null);
  await t.test('staff-lifecycle / no timeout retry', () => assert.equal(calls, 1));
  assert.equal((await evidence(next.reference)).filter(row => row.outcome === 'unknown').length, 1);
  assert.equal(await cancel(next.reference), true);
}
