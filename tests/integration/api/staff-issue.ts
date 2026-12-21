import { isDeepStrictEqual } from 'node:util';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { checkStaffRestart } from './staff-restart.ts';
import { checkStaffRecovery } from './staff-recovery.ts';
import { checkStaffLifecycle } from './staff-lifecycle.ts';
import { resendStaffInvitation } from '../../../apps/api/src/staff-issue.ts';
import type { Session } from '../fixtures/access/request-reader.ts';
import { installIssuer, staffFixture, type StaffFixture } from '../fixtures/staff/issuer.ts';

async function checkDeniedIssues(t: TestContext, fixture: StaffFixture) {
  const { db, app, sink, home, otherFirm, address, firm, sent, issue, count } = fixture;
  await assert.rejects(app.query('SELECT FROM protected_audit.staff_issuance'), { code: '42501' });
  await assert.rejects(sink.query('SELECT FROM firm_access.staff_invitations'), { code: '42501' });
  const id = randomUUID();
  assert.equal(await issue(id), null); // A missing protected writer must roll back creation.
  assert.equal(await count(), 0);
  await t.test('staff-issue / no premature send', () => assert.equal(sent.length, 0));
  assert.equal(await issue(id, address, otherFirm.organizationId), null);
  assert.equal((await db.query(`SELECT FROM protected_audit.staff_failures WHERE stage = 'denial'
    AND actor_id = $1 AND organization_id = $2 AND action_id IS NULL`, [home.membershipId, firm])).rowCount, 1);
  assert.equal(await issue(id, address, firm, 'unknown'), null);
  assert.equal((await db.query(`SELECT FROM protected_audit.staff_failures WHERE stage = 'denial'
    AND actor_id IS NULL AND organization_id IS NULL`)).rowCount, 1);
  await db.query('GRANT EXECUTE ON FUNCTION protected_audit.record_staff_issue(uuid,uuid,uuid,text,text,text) TO access_owner');
  for (const email of ['@firm.example', 'a@firm', ' ' + address, address + '\n', 'a@-firm.example']) {
    assert.equal(await issue(id, email), null);
  }
  const [{ verified_email: existing }] = (await db.query(`SELECT p.verified_email FROM firm_access.identities p
    JOIN firm_access.memberships m ON m.identity_id = p.id WHERE m.id = $1`, [home.membershipId])).rows;
  assert.equal(await issue(id, existing), null);
  assert.equal(await issue('malformed'), null);
  assert.equal(await issue(id, address + '\0'), null);
  assert.equal(await issue(id, address, otherFirm.organizationId), null);
  assert.equal(await issue(id, address, firm, otherFirm.sessionToken), null);
  assert.equal(await issue(id, address, firm, 'unknown'), null);
  await db.query('ALTER TABLE firm_access.memberships DROP CONSTRAINT memberships_role_check');
  await db.query("UPDATE firm_access.memberships SET role = 'member' WHERE id = $1", [home.membershipId]);
  assert.equal(await issue(id), null);
  await db.query("UPDATE firm_access.memberships SET role = 'administrator' WHERE id = $1", [home.membershipId]);
  await db.query("ALTER TABLE firm_access.memberships ADD CONSTRAINT memberships_role_check CHECK (role = 'administrator')");
  assert.equal(await count(), 0);
  await t.test('staff-issue / no denied delivery', () => assert.equal(sent.length, 0));
  return id;
}

async function checkSameAction(t: TestContext, fixture: StaffFixture, id: string) {
  const { db, home, address, firm, issue, policy, sent, count } = fixture;
  await policy(5);
  const [left, right] = await Promise.all([issue(id), issue(id)]);
  assert.ok(left && right, 'staff-issue / both concurrent calls returned');
  await t.test('staff-issue / stable reference', () => assert.equal(left.reference, right.reference));
  await t.test('staff-issue / original expiry', () => assert.deepEqual(left.expiresAt, right.expiresAt));
  await t.test('staff-issue / one delivery', () => assert.equal(isDeepStrictEqual(sent, [address]), true));
  const status = await issue(id);
  await t.test('staff-issue / safe status', () => assert.deepEqual(status, { reference: left.reference, expiresAt: left.expiresAt, delivery: 'sent' }));
  assert.equal(await issue(id, 'new@firm.example'), null);
  assert.equal(await issue(randomUUID()), null);
  assert.equal(await count(), 1);
  await policy(60);
  assert.deepEqual(await issue(id), status);
  const lifetime = await db.query(`SELECT FROM firm_access.staff_invitations
    WHERE issuer_id = $1 AND organization_id = $2 AND role = 'member'
      AND work_email = $3 AND expires_at - issued_at = interval '5 minutes'`, [home.membershipId, firm, address]);
  await t.test('staff-issue / policy lifetime', () => assert.equal(lifetime.rowCount, 1));
}

async function checkFailedDeliveries(t: TestContext, fixture: StaffFixture) {
  const { issue, db, firm, home, sent, count } = fixture;
  for (const [name, outcome] of [['fail', 'failed'], ['lost', 'unknown']]) {
    const action = randomUUID();
    const email = name + '.lee@firm.example';
    const result = await issue(action, email);
    assert.ok(result);
    await t.test('staff-issue / delivery outcome ' + name, () => assert.equal(result.delivery, outcome));
    await t.test('staff-issue / safe receipt fields ' + name, () => assert.deepEqual(Object.keys(result).sort(), ['delivery', 'expiresAt', 'reference']));
    assert.deepEqual(await issue(action, email), result);
    await t.test('staff-issue / single attempt ' + name, () => assert.equal(sent.filter(value => value === email).length, 1));
    assert.equal((await db.query(`SELECT FROM firm_access.staff_invitations WHERE id = $1
      AND retired_at IS NULL AND expires_at - issued_at = interval '60 minutes' AND EXISTS (SELECT FROM firm_access.staff_actions WHERE invitation_id = $1 AND delivery = $2)`,
      [result.reference, outcome])).rowCount, 1);
    const events = await db.query(`SELECT e.outcome FROM protected_audit.staff_issuance e
      JOIN firm_access.memberships m ON m.id = e.actor_id
      JOIN firm_access.identities p ON m.identity_id = p.id AND e.verified_email = p.verified_email
      WHERE e.actor_id = $1 AND e.organization_id = $2 AND e.invitation_id = $3 AND e.actor_role = 'administrator'
      ORDER BY e.outcome`, [home.membershipId, firm, result.reference]);
    await t.test('staff-issue / event outcomes ' + name, () => assert.deepEqual(events.rows.map(row => row.outcome), ['created', outcome, 'replayed'].sort()));
  }
  assert.equal(await count(), 3);
  await t.test('staff-issue / send count after failures', () => assert.equal(sent.length, 3));
}

async function checkDenialReceipts({ db, firm, home, otherFirm }: StaffFixture) {
  assert.equal((await db.query("SELECT FROM protected_audit.staff_issuance WHERE outcome = 'denied'")).rowCount, 14);
  assert.equal((await db.query(`SELECT FROM protected_audit.staff_issuance WHERE organization_id IS NULL
    AND actor_id IS NULL AND invitation_id IS NULL AND outcome = 'denied' AND reason = 'authority'`)).rowCount, 1);
  for (const session of [home, otherFirm]) {
    assert.equal((await db.query(`SELECT FROM protected_audit.staff_issuance
      WHERE organization_id = $1 AND actor_id = $2 AND actor_role = 'administrator'
        AND outcome = 'denied' AND reason = 'authority' AND target_id IS NULL AND invitation_id IS NULL`,
      [session.organizationId, session.membershipId])).rowCount, 1);
  }
  assert.equal((await db.query(`SELECT FROM protected_audit.staff_issuance e
    JOIN firm_access.memberships m ON m.id = e.actor_id
    JOIN firm_access.identities p ON p.id = m.identity_id AND p.verified_email = e.verified_email
    WHERE e.organization_id = $1 AND e.actor_id = $2 AND e.actor_role = 'member'
      AND e.outcome = 'denied' AND e.reason = 'authority' AND e.invitation_id IS NULL`,
    [firm, home.membershipId])).rowCount, 1);
}

async function checkUnknownOutcome(t: TestContext, fixture: StaffFixture) {
  const { db, policy, sent, issue, count } = fixture;
  // An accepted send whose protected outcome cannot commit stays uncertain.
  await db.query(`ALTER TABLE protected_audit.staff_issuance ADD CONSTRAINT offline
    CHECK (outcome <> 'sent') NOT VALID`);
  await policy(5);
  const ambiguous = randomUUID();
  const receipt = await issue(ambiguous, 'ack.lee@firm.example');
  assert.ok(receipt, 'staff-issue / receipt before delivery status');
  assert.equal(receipt.delivery, 'unknown', 'staff-issue / uncertain result');
  await db.query('ALTER TABLE protected_audit.staff_issuance DROP CONSTRAINT offline');
  assert.deepEqual(await issue(ambiguous, 'ack.lee@firm.example'), receipt);
  await t.test('staff-issue / no blind retry', () => assert.equal(sent.length, 4));
  const duplicate = () => issue(randomUUID(), 'same.lee@firm.example');
  const competing = await Promise.all([duplicate(), duplicate()]);
  await t.test('staff-issue / one competing winner', () => assert.equal(competing.filter(Boolean).length, 1));
  await t.test('staff-issue / one competing delivery', () => assert.equal(sent.length, 5));
  assert.equal(await count(), 5);
  return { ambiguous, receipt };
}

type UncertainSend = Awaited<ReturnType<typeof checkUnknownOutcome>>;

async function checkBlockedIssue(t: TestContext, fixture: StaffFixture, reference: string, email: string) {
  const { db, issue, home, count, sent } = fixture;
  let waiting: Promise<unknown> | undefined;
  const delayed = await db.connect();
  try {
    await delayed.query('BEGIN');
    const recorded = await delayed.query(`SELECT firm_access.finish_staff_send(attempt_id, 'sent') AS outcome
      FROM firm_access.staff_actions WHERE invitation_id = $1`, [reference]);
    assert.equal(recorded.rows[0]?.outcome, 'sent', 'staff-issue / late receipt before blocked issuance');
    const pending = issue(randomUUID(), email);
    waiting = Promise.allSettled([pending]);
    for (let i = 0; ; i++) {
      const wait = await db.query(`SELECT FROM pg_stat_activity WHERE usename = 'staff_issuer'
        AND wait_event_type = 'Lock' AND query LIKE '%firm_access.staff_action(%'`);
      if (wait.rowCount) break;
      assert.ok(i < 100, 'expected issuance to wait for the delivery observation');
      await delay(20);
    }
    await db.query(`UPDATE firm_access.fixture_clock SET instant =
      (SELECT max(idle_until) FROM firm_access.sessions WHERE membership_id = $1)`, [home.membershipId]);
    await delayed.query('COMMIT');
    assert.equal(await pending, null);
    assert.equal(await count(), 5);
    await t.test('staff-issue / late receipt', async () => {
      const committed = await db.query(`SELECT FROM protected_audit.staff_issuance
        WHERE invitation_id = $1 AND outcome = 'sent'`, [reference]);
      assert.equal(committed.rowCount, 1);
    });
    await t.test('staff-issue / unchanged send count', () => assert.equal(sent.length, 5));
  } finally {
    delayed.release(true);
    await waiting;
  }
}

async function checkExpiryAndReplacement(t: TestContext, fixture: StaffFixture, { receipt, ambiguous }: UncertainSend) {
  const { db, app, sink, send, sent, issue, count, firm, home } = fixture;
  const email = 'ack.lee@firm.example';
  await db.query(`UPDATE firm_access.fixture_clock SET instant =
    (SELECT expires_at FROM firm_access.staff_invitations WHERE id = $1)`, [receipt.reference]);
  const expiry = async () => (await db.query(`SELECT e.invitation_id FROM protected_audit.staff_issuance e
    JOIN firm_access.staff_actions d ON d.id = e.action_id AND d.invitation_id = e.invitation_id
    WHERE e.invitation_id = $1 AND e.actor_id = $2 AND e.organization_id = $3
      AND e.outcome = 'expired' AND e.actor_role = 'administrator'`, [receipt.reference, home.membershipId, firm])).rows;
  await db.query(`ALTER TABLE protected_audit.staff_issuance ADD CONSTRAINT no_expiry
    CHECK (outcome <> 'expired') NOT VALID`);
  assert.equal(await issue(randomUUID(), email), null);
  assert.deepEqual(await expiry(), []);
  assert.equal(await count(), 5);
  assert.equal((await db.query('SELECT FROM firm_access.staff_invitations WHERE id = $1 AND retired_at IS NULL',
    [receipt.reference])).rowCount, 1);
  await db.query('ALTER TABLE protected_audit.staff_issuance DROP CONSTRAINT no_expiry');
  assert.deepEqual(await issue(ambiguous, email), receipt);
  assert.deepEqual(await expiry(), [{ invitation_id: receipt.reference }]);
  await checkBlockedIssue(t, fixture, receipt.reference, email);
  // Return to a separate valid-session timeline at the original offer boundary.
  await db.query(`UPDATE firm_access.fixture_clock SET instant =
    (SELECT expires_at FROM firm_access.staff_invitations WHERE id = $1)`, [receipt.reference]);
  assert.equal(await resendStaffInvitation(app, sink, send, home.sessionToken, firm, randomUUID(), receipt.reference), null);
  const replacement = await issue(randomUUID(), email);
  assert.ok(replacement);
  await t.test('staff-issue / new reference', () => assert.notEqual(replacement.reference, receipt.reference));
  assert.deepEqual(await issue(ambiguous, email), { ...receipt, delivery: 'sent' });
  await t.test('staff-issue / one replacement send', () => assert.equal(sent.length, 6));
  assert.deepEqual(await expiry(), [{ invitation_id: receipt.reference }]);
  assert.equal((await db.query(`SELECT FROM firm_access.staff_invitations WHERE work_email = $1
    AND retired_at IS NULL AND id = $2`, [email, replacement.reference])).rowCount, 1);
}

// In this disposable database, advance the offer and session clocks
// together while a late sender observation holds the expired offer lock.
async function withOfferClock(db: pg.Pool, check: () => Promise<void>) {
  const definition = async (signature: string) => (await db.query(
    'SELECT pg_get_functiondef($1::regprocedure) AS sql', [signature])).rows[0].sql;
  const [guard, command] = await Promise.all([
    definition('firm_access.checked_session(bytea,text,uuid,boolean)'),
    definition('firm_access.staff_action(bytea,uuid,uuid,text,uuid,text)'),
  ]);
  await db.query(await readFile(new URL('../fixtures/session/clock.sql', import.meta.url), 'utf8'));
  try {
    for (const [index, sql] of [guard, command].entries()) {
      assert.equal(sql.split('clock_timestamp()').length, 2, 'fixture requires one clock sample in function ' + index);
      await db.query(sql.replace('clock_timestamp()', '(SELECT instant FROM firm_access.fixture_clock)'));
    }
    await check();
  } finally {
    await db.query(guard);
    await db.query(command);
    await db.query('DROP TABLE firm_access.fixture_clock');
  }
}

async function checkStaffIssue(t: TestContext, db: pg.Pool, connection: string, home: Session, otherFirm: Session) {
  const { issuer, observer, sender } = await installIssuer(db, connection);
  const app = new pg.Pool({ connectionString: issuer.href });
  const sink = new pg.Pool({ connectionString: observer.href });
  try {
    const fixture = staffFixture(db, app, sink, home, otherFirm);
    const id = await checkDeniedIssues(t, fixture);
    await checkSameAction(t, fixture, id);
    await checkFailedDeliveries(t, fixture);
    await checkDenialReceipts(fixture);
    const uncertain = await checkUnknownOutcome(t, fixture);
    await withOfferClock(db, () => checkExpiryAndReplacement(t, fixture, uncertain));
    await fixture.policy(10);
    await checkStaffLifecycle(t, db, app, sink, home, otherFirm);
    await checkStaffRecovery(t, db, app, sink, home, otherFirm);
    await checkStaffRestart(t, db, app, sink, home, otherFirm, issuer.href, observer.href, sender.href);
  } finally {
    await Promise.all([app.end(), sink.end()]);
  }
}

export { checkStaffIssue };
