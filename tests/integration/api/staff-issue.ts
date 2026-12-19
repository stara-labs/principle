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
import { resendStaffInvitation, issueStaffInvitation } from '../../../apps/api/src/staff-issue.ts';

type Session = { organizationId: string; membershipId: string; sessionToken: string };

export async function checkStaffIssue(t: TestContext, db: pg.Pool, connection: string, a: Session, b: Session) {
  const sender = new URL(connection);
  sender.username = 'staff_sender';
  sender.password = randomUUID();
  const issuer = new URL(connection);
  const observer = new URL(connection);
  issuer.username = 'staff_issuer';
  observer.username = 'staff_observer';
  issuer.password = randomUUID();
  observer.password = randomUUID();
  const load = (name: string) => readFile(new URL('../../../deploy/database/migrations/003-staff-invitations/' + name, import.meta.url), 'utf8');
  await db.query(`
    SET ROLE access_owner;
    ${await load('staff-issue.sql')}
    RESET ROLE;
    GRANT SELECT (id, organization_id, actor_id, operation, target_id, invitation_id) ON firm_access.staff_actions TO audit_owner;
    SET ROLE audit_owner;
    ${await load('staff-issue-audit.sql')}
    RESET ROLE;
    GRANT EXECUTE ON FUNCTION protected_audit.staff_failure(uuid,uuid,text,uuid,text) TO access_owner;
    CREATE ROLE staff_sender LOGIN PASSWORD '${sender.password}';
    GRANT USAGE ON SCHEMA firm_access TO staff_sender;
    GRANT EXECUTE ON FUNCTION firm_access.accept_staff_handoff(uuid,uuid,text) TO staff_sender;
    CREATE ROLE staff_issuer LOGIN PASSWORD '${issuer.password}';
    CREATE ROLE staff_observer LOGIN PASSWORD '${observer.password}';
    GRANT USAGE ON SCHEMA firm_access TO staff_issuer, staff_observer;
    GRANT EXECUTE ON FUNCTION firm_access.staff_action(bytea,uuid,uuid,text,uuid,text) TO staff_issuer;
    GRANT EXECUTE ON FUNCTION firm_access.reconcile_staff_send(uuid,uuid) TO staff_observer;
    GRANT EXECUTE ON FUNCTION firm_access.finish_staff_send(uuid,text,uuid) TO staff_observer;
  `);
  const app = new pg.Pool({ connectionString: issuer.href });
  const sink = new pg.Pool({ connectionString: observer.href });
  const sent: string[] = [];
  const send = async (email: string, reference: string) => {
    sent.push(email);
    const committed = await db.query(`SELECT FROM firm_access.staff_invitations i
      JOIN protected_audit.staff_issuance e ON e.invitation_id = i.id
      WHERE i.id = $1 AND i.work_email = $2 AND EXISTS (SELECT FROM firm_access.staff_actions WHERE invitation_id = i.id AND delivery = 'unknown') AND e.outcome = 'created'`,
      [reference, email]);
    if (!committed.rowCount) throw new Error('missing commit');
    if (email.startsWith('lost.')) throw new Error('synthetic-private-detail');
    return email.startsWith('fail.') ? 'failed' as const : 'sent' as const;
  };
  const firm = a.organizationId;
  const address = 'Alex.Lee@firm.example';
  const issue = (id: string, email = address, target = firm, token = a.sessionToken) =>
    issueStaffInvitation(app, sink, send, token, target, id, email);
  const count = async () => (await db.query('SELECT FROM firm_access.staff_invitations')).rowCount;
  try {
    await assert.rejects(app.query('SELECT FROM protected_audit.staff_issuance'), { code: '42501' });
    await assert.rejects(sink.query('SELECT FROM firm_access.staff_invitations'), { code: '42501' });
    const id = randomUUID();
    assert.equal(await issue(id), null); // A missing protected writer must roll back creation.
    assert.equal(await count(), 0);
    await t.test('staff-issue / no premature send', () => assert.equal(sent.length, 0));
    assert.equal(await issue(id, address, b.organizationId), null);
    assert.equal((await db.query(`SELECT FROM protected_audit.staff_failures WHERE stage = 'denial'
      AND actor_id = $1 AND organization_id = $2 AND action_id IS NULL`, [a.membershipId, firm])).rowCount, 1);
    assert.equal(await issue(id, address, firm, 'unknown'), null);
    assert.equal((await db.query(`SELECT FROM protected_audit.staff_failures WHERE stage = 'denial'
      AND actor_id IS NULL AND organization_id IS NULL`)).rowCount, 1);
    await db.query('GRANT EXECUTE ON FUNCTION protected_audit.record_staff_issue(uuid,uuid,uuid,text,text,text) TO access_owner');
    for (const email of ['@firm.example', 'a@firm', ' ' + address, address + '\n', 'a@-firm.example']) {
      assert.equal(await issue(id, email), null);
    }
    const [{ verified_email: existing }] = (await db.query(`SELECT p.verified_email FROM firm_access.identities p
      JOIN firm_access.memberships m ON m.identity_id = p.id WHERE m.id = $1`, [a.membershipId])).rows;
    assert.equal(await issue(id, existing), null);
    assert.equal(await issue('malformed'), null);
    assert.equal(await issue(id, address + '\0'), null);
    assert.equal(await issue(id, address, b.organizationId), null);
    assert.equal(await issue(id, address, firm, b.sessionToken), null);
    assert.equal(await issue(id, address, firm, 'unknown'), null);
    await db.query('ALTER TABLE firm_access.memberships DROP CONSTRAINT memberships_role_check');
    await db.query("UPDATE firm_access.memberships SET role = 'member' WHERE id = $1", [a.membershipId]);
    assert.equal(await issue(id), null);
    await db.query("UPDATE firm_access.memberships SET role = 'administrator' WHERE id = $1", [a.membershipId]);
    await db.query("ALTER TABLE firm_access.memberships ADD CONSTRAINT memberships_role_check CHECK (role = 'administrator')");
    assert.equal(await count(), 0);
    await t.test('staff-issue / no denied delivery', () => assert.equal(sent.length, 0));

    const policy = (minutes: number) => db.query(
      'UPDATE firm_access.organizations SET invitation_minutes = $1 WHERE id = $2', [minutes, firm]);
    await policy(5);
    const [left, right] = await Promise.all([issue(id), issue(id)]);
    assert.ok(left && right);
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
        AND work_email = $3 AND expires_at - issued_at = interval '5 minutes'`, [a.membershipId, firm, address]);
    await t.test('staff-issue / policy lifetime', () => assert.equal(lifetime.rowCount, 1));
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
        ORDER BY e.outcome`, [a.membershipId, firm, result.reference]);
      await t.test('staff-issue / event outcomes ' + name, () => assert.deepEqual(events.rows.map(row => row.outcome), ['created', outcome, 'replayed'].sort()));
    }
    assert.equal(await count(), 3);
    await t.test('staff-issue / send count after failures', () => assert.equal(sent.length, 3));
    assert.equal((await db.query("SELECT FROM protected_audit.staff_issuance WHERE outcome = 'denied'")).rowCount, 14);
    assert.equal((await db.query(`SELECT FROM protected_audit.staff_issuance WHERE organization_id IS NULL
      AND actor_id IS NULL AND invitation_id IS NULL AND outcome = 'denied' AND reason = 'authority'`)).rowCount, 1);
    for (const session of [a, b]) {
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
      [firm, a.membershipId])).rowCount, 1);
    // An accepted send whose protected outcome cannot commit stays uncertain.
    await db.query(`ALTER TABLE protected_audit.staff_issuance ADD CONSTRAINT offline
      CHECK (outcome <> 'sent') NOT VALID`);
    await policy(5);
    const ambiguous = randomUUID();
    const receipt = await issue(ambiguous, 'ack.lee@firm.example');
    await t.test('staff-issue / uncertain result', () => assert.equal(receipt?.delivery, 'unknown'));
    await db.query('ALTER TABLE protected_audit.staff_issuance DROP CONSTRAINT offline');
    assert.deepEqual(await issue(ambiguous, 'ack.lee@firm.example'), receipt);
    await t.test('staff-issue / no blind retry', () => assert.equal(sent.length, 4));
    const duplicate = () => issue(randomUUID(), 'same.lee@firm.example');
    const competing = await Promise.all([duplicate(), duplicate()]);
    await t.test('staff-issue / one competing winner', () => assert.equal(competing.filter(Boolean).length, 1));
    await t.test('staff-issue / one competing delivery', () => assert.equal(sent.length, 5));
    assert.equal(await count(), 5);
    // In this disposable database, advance the offer and session clocks
    // together while a late sender observation holds the expired offer lock.
    const definition = async (signature: string) => (await db.query(
      'SELECT pg_get_functiondef($1::regprocedure) AS sql', [signature])).rows[0].sql;
    const guard = await definition('firm_access.checked_session(bytea,text,uuid,boolean)');
    const command = await definition('firm_access.staff_action(bytea,uuid,uuid,text,uuid,text)');
    await db.query(await readFile(new URL('../fixtures/session/clock.sql', import.meta.url), 'utf8'));
    for (const [index, sql] of [guard, command].entries()) {
      assert.equal(sql.split('clock_timestamp()').length, 2, 'fixture requires one clock sample in function ' + index);
      await db.query(sql.replace('clock_timestamp()', '(SELECT instant FROM firm_access.fixture_clock)'));
    }
    const email = 'ack.lee@firm.example';
    await db.query(`UPDATE firm_access.fixture_clock SET instant =
      (SELECT expires_at FROM firm_access.staff_invitations WHERE id = $1)`, [receipt!.reference]);
    const expiry = async () => (await db.query(`SELECT e.invitation_id FROM protected_audit.staff_issuance e
      JOIN firm_access.staff_actions d ON d.id = e.action_id AND d.invitation_id = e.invitation_id
      WHERE e.invitation_id = $1 AND e.actor_id = $2 AND e.organization_id = $3
        AND e.outcome = 'expired' AND e.actor_role = 'administrator'`, [receipt!.reference, a.membershipId, firm])).rows;
    await db.query(`ALTER TABLE protected_audit.staff_issuance ADD CONSTRAINT no_expiry
      CHECK (outcome <> 'expired') NOT VALID`);
    assert.equal(await issue(randomUUID(), email), null);
    assert.deepEqual(await expiry(), []);
    assert.equal(await count(), 5);
    assert.equal((await db.query('SELECT FROM firm_access.staff_invitations WHERE id = $1 AND retired_at IS NULL',
      [receipt!.reference])).rowCount, 1);
    await db.query('ALTER TABLE protected_audit.staff_issuance DROP CONSTRAINT no_expiry');
    assert.deepEqual(await issue(ambiguous, email), receipt);
    assert.deepEqual(await expiry(), [{ invitation_id: receipt!.reference }]);
    const delayed = await db.connect();
    try {
      await delayed.query('BEGIN');
      const recorded = await delayed.query(`SELECT firm_access.finish_staff_send(attempt_id, 'sent') AS outcome
        FROM firm_access.staff_actions WHERE invitation_id = $1`, [receipt!.reference]);
      await t.test('staff-issue / late receipt', () => assert.equal(recorded.rows[0].outcome, 'sent'));
      const pending = issue(randomUUID(), email);
      for (let i = 0; ; i++) {
        const wait = await db.query(`SELECT FROM pg_stat_activity WHERE usename = 'staff_issuer'
          AND wait_event_type = 'Lock' AND query LIKE '%firm_access.staff_action(%'`);
        if (wait.rowCount) break;
        assert.ok(i < 100, 'expected issuance to wait for the delivery observation');
        await delay(20);
      }
      await db.query(`UPDATE firm_access.fixture_clock SET instant =
        (SELECT max(idle_until) FROM firm_access.sessions WHERE membership_id = $1)`, [a.membershipId]);
      await delayed.query('COMMIT');
      assert.equal(await pending, null);
      assert.equal(await count(), 5);
      await t.test('staff-issue / unchanged send count', () => assert.equal(sent.length, 5));
    } finally {
      delayed.release(true);
    }
    // Return to a separate valid-session timeline at the original offer boundary.
    await db.query(`UPDATE firm_access.fixture_clock SET instant =
      (SELECT expires_at FROM firm_access.staff_invitations WHERE id = $1)`, [receipt!.reference]);
    assert.equal(await resendStaffInvitation(app, sink, send, a.sessionToken, firm, randomUUID(), receipt!.reference), null);
    const replacement = await issue(randomUUID(), email);
    assert.ok(replacement);
    await t.test('staff-issue / new reference', () => assert.notEqual(replacement.reference, receipt!.reference));
    assert.deepEqual(await issue(ambiguous, email), { ...receipt, delivery: 'sent' });
    await t.test('staff-issue / one replacement send', () => assert.equal(sent.length, 6));
    assert.deepEqual(await expiry(), [{ invitation_id: receipt!.reference }]);
    assert.equal((await db.query(`SELECT FROM firm_access.staff_invitations WHERE work_email = $1
      AND retired_at IS NULL AND id = $2`, [email, replacement.reference])).rowCount, 1);
    await db.query(guard);
    await db.query(command);
    await db.query('DROP TABLE firm_access.fixture_clock');
    await policy(10);
    await checkStaffLifecycle(t, db, app, sink, a, b);
    await checkStaffRecovery(t, db, app, sink, a, b);
    await checkStaffRestart(t, db, app, sink, a, b, issuer.href, observer.href, sender.href);
  } finally {
    await Promise.all([app.end(), sink.end()]);
  }
}
