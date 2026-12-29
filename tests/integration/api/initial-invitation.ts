import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { initialInvitations, operatorRoles, type InitialInvitations, type Login } from '../fixtures/operator/approvals.ts';
import { observeInitial } from '../fixtures/operator/panel.ts';
import { checkOperatorPrivileges } from './operator-panel.ts';

async function checkIssueDenials(t: TestContext, db: pg.Pool, setup: InitialInvitations, actor: string) {
  const { operator, observer, approve, verify, issue, mail, panel } = setup;
  const { approval, partner } = await approve('Named+Admin@example.test');
  assert.equal(await issue(approval), null, 'initial-invitation / unverified recipient');
  assert.equal(await issue(randomUUID()), null, 'initial-invitation / unknown approval');
  await t.test('initial-invitation / no premature send', () => assert.equal(mail.length, 0));
  await verify(approval);
  await assert.rejects(db.query("UPDATE firm_access.approvals SET work_email='different@example.test' WHERE id=$1", [approval]));
  await db.query("UPDATE firm_access.initial_checks SET mfa_at=now()+interval '1 minute' WHERE approval_id=$1", [approval]);
  try {
    assert.equal(await issue(approval), null, 'initial-invitation / MFA from the future');
  } finally {
    await db.query('UPDATE firm_access.initial_checks SET mfa_at=now() WHERE approval_id=$1', [approval]);
  }
  await assert.rejects(operator.query('SELECT * FROM firm_access.provision($1)', [approval]), { code: '42501' });
  await assert.rejects(operator.query('SELECT * FROM protected_audit.initial_delivery'), { code: '42501' });
  await assert.rejects(observer.query('SELECT * FROM firm_access.operator_queue($1)', [panel.digest]), { code: '42501' });
  await assert.rejects(operator.query('SELECT * FROM firm_access.operator_sessions'), { code: '42501' });
  assert.equal((await operator.query("SELECT * FROM firm_access.panel_issue($1,$2,$2,'','')",
    [panel.digest, approval])).rowCount, 0);

  const before = panel.signals.length;
  await db.query('ALTER TABLE protected_audit.initial_delivery RENAME TO unavailable');
  try {
    assert.equal(await issue(approval), null, 'initial-invitation / unavailable audit writer');
  } finally {
    await db.query('ALTER TABLE protected_audit.unavailable RENAME TO initial_delivery');
  }
  await t.test('initial-invitation / audit rollback emits one independent failure signal', () =>
    assert.deepEqual(panel.signals.slice(before), ['failed']));
  assert.equal((await db.query(`SELECT FROM firm_access.events
    WHERE actor_id=$1 AND approval_id=$2 AND outcome='failed'`, [actor, approval])).rowCount, 1);
  assert.equal((await db.query('SELECT FROM firm_access.organizations WHERE partner_id=$1', [partner])).rowCount, 0);
  assert.equal(mail.length, 0, 'initial-invitation / denials send nothing');
  return { approval, partner };
}

type Approval = Awaited<ReturnType<typeof checkIssueDenials>>;

async function checkReplay(t: TestContext, db: pg.Pool, setup: InitialInvitations, approval: string) {
  const { issue, mail } = setup;
  const results = await Promise.all([issue(approval), issue(approval)]);
  assert.equal(mail.length, 1, 'initial-invitation / one initial delivery');
  const original = mail[0];
  await t.test('initial-invitation / exact recipient', () => assert.equal((original.address) === 'Named+Admin@example.test', true));
  for (const result of results) {
    assert.ok(result, 'initial-invitation / concurrent receipt');
    assert.equal(result.firm, original.firm, 'initial-invitation / concurrent firm');
    assert.equal(result.reference, results[0]?.reference, 'initial-invitation / concurrent reference');
    assert.equal(result.expiresAt.getTime(), original.expiresAt.getTime(), 'initial-invitation / concurrent expiry');
  }
  const receipt = await issue(approval);
  assert.ok(receipt, 'initial-invitation / replay receipt');
  assert.equal(receipt.status, 'accepted', 'initial-invitation / replay status');
  assert.equal(receipt.firm, original.firm, 'initial-invitation / replay firm');
  await t.test('initial-invitation / receipt fields', () => assert.deepEqual(Object.keys(receipt).sort(), ['expiresAt', 'firm', 'reference', 'status']));
  assert.equal(mail.length, 1, 'initial-invitation / replay sends nothing');
  assert.equal((await db.query('SELECT FROM firm_access.memberships WHERE organization_id=$1', [original.firm])).rowCount, 0);
  return original;
}

async function checkCorrection(t: TestContext, db: pg.Pool, setup: InitialInvitations, actor: string,
  { approval, partner }: Approval, original: InitialInvitations['mail'][number]) {
  const { approve, verify, issue, mail, observer } = setup;
  const change = await approve('changed@example.test', partner, original.invitation);
  assert.equal(await issue(change.approval), null);
  await verify(change.approval);
  const unknown = await issue(change.approval, async dispatch => {
    mail.push(dispatch);
    throw new Error('Synthetic reply loss');
  });
  assert.equal(unknown?.status, 'unknown', 'initial-invitation / unknown delivery');
  assert.deepEqual(await issue(change.approval), unknown);
  assert.equal(await issue(approval), null);
  assert.equal(mail.length, 2, 'initial-invitation / one replacement');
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
  assert.equal(snapshot.rowCount, 1, 'initial-invitation / delivery evidence before correction');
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
  return { change, replacement };
}

async function checkRenewal(t: TestContext, db: pg.Pool, setup: InitialInvitations, actor: string,
  partner: string, { change, replacement }: Awaited<ReturnType<typeof checkCorrection>>) {
  const { approve, verify, issue, mail } = setup;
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
}

async function checkInitialInvitation(t: TestContext, db: pg.Pool, login: Login) {
  const roles = await operatorRoles(db, login);
  await checkOperatorPrivileges(t, db, roles);
  const setup = await initialInvitations(db, roles);
  const approved = await checkIssueDenials(t, db, setup, roles.actor);
  const original = await checkReplay(t, db, setup, approved.approval);
  const corrected = await checkCorrection(t, db, setup, roles.actor, approved, original);
  await checkRenewal(t, db, setup, roles.actor, approved.partner, corrected);
  return setup;
}

export { checkInitialInvitation };
export type { Login };
