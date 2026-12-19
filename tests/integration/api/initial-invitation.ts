import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { Dispatch, Sender } from '../../../apps/operator/server/operator-panel.ts';
import { operatorFixture, observeInitial } from './operator-panel.ts';

type Login = (name: string) => Promise<pg.Pool>;

// Only the disposable owner can supply the allowlist and evidence that a
// named operator verified the exact recipient through the existing contact.
async function onboarding(db: pg.Pool, login: Login) {
  const operator = await login('initial_operator');
  const observer = await login('initial_observer');
  const actor = randomUUID();
  await db.query(`
    GRANT USAGE ON SCHEMA firm_access TO initial_operator, initial_observer;
    GRANT EXECUTE ON FUNCTION firm_access.operator_binding(uuid,text), firm_access.operator_queue(bytea), firm_access.panel_issue(bytea,uuid,uuid,text,text) TO initial_operator;
    GRANT EXECUTE ON FUNCTION firm_access.observe_initial(uuid,text) TO initial_observer`);
  await db.query(`INSERT INTO firm_access.operators VALUES
    ('initial_operator'::regrole, 'initial_operator', $1, 'Synthetic Operator', 'operator@example.test')`, [actor]);

  async function approve(email: string, partner: string = randomUUID(), replaces?: string) {
    const approval = randomUUID();
    if (replaces) await db.query('UPDATE firm_access.approvals SET retired = true WHERE partner_id = $1 AND NOT retired', [partner]);
    await db.query(`INSERT INTO firm_access.approvals(id, partner_id, administrator_name, work_email, replaces)
      VALUES ($1,$2,'Synthetic Administrator',$3,$4)`, [approval, partner, email, replaces]);
    return { approval, partner };
  }

  async function verify(approval: string, name = 'Synthetic Firm') {
    await db.query(`INSERT INTO firm_access.initial_checks VALUES
      ($1,$2,gen_random_uuid(),clock_timestamp(),'existing_contact_confirmed',$3,clock_timestamp(),clock_timestamp()+interval '5 minutes')`, [approval, actor, name]);
  }
  return { operator, observer, actor, approve, verify };
}

async function checkInitialInvitation(t: TestContext, db: pg.Pool, login: Login) {
  const { operator, observer, actor, approve, verify } = await onboarding(db, login);
  const mail: Dispatch[] = [];
  const send: Sender = async dispatch => {
    mail.push(dispatch);
    return { attempt: dispatch.attempt, verdict: 'accepted' };
  };
  const panel = await operatorFixture(db, operator, observer, actor);
  const issue = (id: string, sender: Sender = send) => panel.submit(id, sender);
  const { approval, partner } = await approve('Named+Admin@example.test');
  assert.equal(await issue(approval), null);
  assert.equal(await issue(randomUUID()), null);
  await t.test('initial-invitation / no premature send', () => assert.equal(mail.length, 0));
  await verify(approval);
  await assert.rejects(db.query("UPDATE firm_access.approvals SET work_email='different@example.test' WHERE id=$1", [approval]));
  await db.query("UPDATE firm_access.initial_checks SET mfa_at=now()+interval '1 minute' WHERE approval_id=$1", [approval]);
  assert.equal(await issue(approval), null);
  await db.query('UPDATE firm_access.initial_checks SET mfa_at=now() WHERE approval_id=$1', [approval]);
  await assert.rejects(operator.query('SELECT * FROM firm_access.provision($1)', [approval]), { code: '42501' });
  await assert.rejects(operator.query('SELECT * FROM protected_audit.initial_delivery'), { code: '42501' });
  await assert.rejects(observer.query('SELECT * FROM firm_access.operator_queue($1)', [panel.digest]), { code: '42501' });
  await assert.rejects(operator.query('SELECT * FROM firm_access.operator_sessions'), { code: '42501' });
  assert.equal((await operator.query("SELECT * FROM firm_access.panel_issue($1,$2,$2,'','')",
    [panel.digest, approval])).rowCount, 0);

  await db.query('ALTER TABLE protected_audit.initial_delivery RENAME TO unavailable');
  assert.equal(await issue(approval), null);
  await db.query('ALTER TABLE protected_audit.unavailable RENAME TO initial_delivery');
  assert.equal((await db.query(`SELECT FROM firm_access.events
    WHERE actor_id=$1 AND approval_id=$2 AND outcome='failed'`, [actor, approval])).rowCount, 1);
  assert.equal((await db.query('SELECT FROM firm_access.organizations WHERE partner_id=$1', [partner])).rowCount, 0);
  await t.test('initial-invitation / denials send nothing', () => assert.equal(mail.length, 0));
  const results = await Promise.all([issue(approval), issue(approval)]);
  const original = mail[0];
  await t.test('initial-invitation / one initial delivery', () => assert.equal(mail.length, 1));
  await t.test('initial-invitation / exact recipient', () => assert.equal((original.address) === 'Named+Admin@example.test', true));
  assert.ok(results.every(result => result && result.firm === original.firm && result.reference === results[0]?.reference
    && result.expiresAt.getTime() === original.expiresAt.getTime()));
  const receipt = await issue(approval);
  assert.ok(receipt && receipt.status === 'accepted' && receipt.firm === original.firm);
  await t.test('initial-invitation / receipt fields', () => assert.deepEqual(Object.keys(receipt).sort(), ['expiresAt', 'firm', 'reference', 'status']));
  await t.test('initial-invitation / replay sends nothing', () => assert.equal(mail.length, 1));
  assert.equal((await db.query('SELECT FROM firm_access.memberships WHERE organization_id=$1', [original.firm])).rowCount, 0);

  const change = await approve('changed@example.test', partner, original.invitation);
  assert.equal(await issue(change.approval), null);
  await verify(change.approval);
  const unknown = await issue(change.approval, async dispatch => {
    mail.push(dispatch);
    throw new Error('Synthetic reply loss');
  });
  await t.test('initial-invitation / unknown delivery', () => assert.equal(unknown?.status, 'unknown'));
  assert.deepEqual(await issue(change.approval), unknown);
  assert.equal(await issue(approval), null);
  await t.test('initial-invitation / one replacement', () => assert.equal(mail.length, 2));
  const replacement = mail[1];
  await t.test('initial-invitation / corrected address', () => assert.equal((replacement.address) === 'changed@example.test', true));
  await t.test('initial-invitation / same firm', () => assert.equal(replacement.firm, original.firm));
  await t.test('initial-invitation / new invitation', () => assert.notEqual(replacement.invitation, original.invitation));
  assert.equal((await db.query(`SELECT FROM firm_access.invitations
    WHERE id=$1 AND cancelled_at IS NOT NULL AND work_email=$2`, [original.invitation, original.address])).rowCount, 1);
  assert.equal(await observeInitial(observer, { attempt: randomUUID(), verdict: 'accepted' }), false);
  assert.equal((await issue(change.approval))?.status, 'unknown');
  const snapshot = await db.query(`SELECT evidence_id, verified_at FROM protected_audit.initial_delivery
    WHERE reference=$1`, [unknown?.reference]);
  await db.query(`UPDATE firm_access.initial_checks SET evidence_id=gen_random_uuid(), verified_at=now()
    WHERE approval_id=$1`, [change.approval]);
  for (let i = 0; i < 2; i++) {
    assert.ok(await observeInitial(observer, { attempt: replacement.attempt, verdict: 'accepted' }));
  }
  assert.equal((await issue(change.approval))?.status, 'accepted');
  await t.test('initial-invitation / no automatic retry', () => assert.equal(mail.length, 2));
  const evidence = await db.query(`SELECT e.actor_id, e.outcome, d.evidence_id, d.verified_at, d.lifetime_minutes, d.outcome AS delivery
    FROM protected_audit.initial_delivery d JOIN protected_audit.events e USING (receipt_id)
    WHERE d.reference=$1 ORDER BY d.outcome`, [unknown?.reference]);
  await t.test('initial-invitation / delivery evidence', () => assert.deepEqual(evidence.rows, ['accepted','unknown'].map(delivery =>
    ({ ...snapshot.rows[0], actor_id: actor, outcome: 'replaced', lifetime_minutes: 10, delivery }))));
  await db.query(`UPDATE firm_access.invitations SET issued_at=now()-interval '11 minutes',
    expires_at=now()-interval '1 minute' WHERE id=$1`, [replacement.invitation]);
  assert.equal(await issue(change.approval), null);
  const renewal = await approve(replacement.address, partner, replacement.invitation);
  await verify(renewal.approval);
  const failed = await issue(renewal.approval, async dispatch => ({ attempt: dispatch.attempt, verdict: 'failed' }));
  await t.test('initial-invitation / failure status', () => assert.equal(failed?.status, 'failed'));
  assert.deepEqual(await issue(renewal.approval), failed);
  await t.test('initial-invitation / failure sends nothing', () => assert.equal(mail.length, 2));
  assert.ok((await db.query(`SELECT FROM firm_access.events WHERE actor_id=$1 AND outcome='failed'`, [actor])).rowCount);
  assert.ok((await db.query(`SELECT FROM firm_access.events WHERE actor_id=$1 AND outcome='denied'`, [actor])).rowCount);
  return { operator, observer, approve, verify, send, mail, panel, issue };
}

export { checkInitialInvitation };
export type { Login };
