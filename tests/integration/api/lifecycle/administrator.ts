import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import type { TestContext } from 'node:test';
import { command, now, receipt, type ServerFixture } from '../../fixtures/access/lifecycle.ts';

async function suspensionScenario(fixture: ServerFixture) {
  const { admin, backup, firm } = await fixture.team();
  const survivor = await fixture.staff(backup, 'Casey');
  const pending = await fixture.issue(backup, 'pending@example.test');
  const separate = await fixture.issue(admin, 'separate@example.test');
  const target = await fixture.find(admin, backup);
  const pendingCount = async () => (await fixture.db.query(`SELECT FROM firm_access.staff_invitations
    WHERE organization_id=$1 AND issuer_id=$2 AND retired_at IS NULL`, [firm, backup.member])).rowCount;
  const fresh = await fixture.sign(admin);
  const suspend = command(target, 'suspend', fresh);
  await fixture.db.query('UPDATE firm_access.organizations SET reauthentication_minutes=1 WHERE id=$1', [firm]);
  return { admin, backup, firm, survivor, pending, separate, pendingCount, fresh, suspend };
}

type Scenario = Awaited<ReturnType<typeof suspensionScenario>>;

async function checkProofDenials(t: TestContext, fixture: ServerFixture, scenario: Scenario) {
  const { admin, backup, suspend } = scenario;
  for (const [name, token] of [
    ['missing', null], ['wrong actor', await fixture.sign(backup)], ['missing MFA', await fixture.sign(admin, now(), false)],
    ['stale under current firm policy', await fixture.sign(admin, now() - 100)],
  ] as const) {
    await t.test('administrator / ' + name + ' proof denied', async () =>
      assert.equal((await fixture.change(admin, { ...suspend, token })).status, 409));
  }
  await t.test('administrator / changed role confirmation denied', async () =>
    assert.equal((await fixture.change(admin, { ...suspend, role: 'member', token: null })).status, 409));
  await t.test('administrator / all reauthentication denials attributed', async () =>
    assert.equal((await fixture.db.query(`SELECT FROM protected_audit.membership_effects
      WHERE target_id=$1 AND reauthenticated=false AND reason='reauthentication'`, [backup.member])).rowCount, 4));
  await t.test('administrator / no change after denials', async () =>
    assert.equal((await fixture.find(admin, backup)).status, 'active'));
}

async function checkAuditRollback(t: TestContext, fixture: ServerFixture, scenario: Scenario, notices: number) {
  const { admin, backup, suspend, pendingCount } = scenario;
  // Force only the success receipt to fail. Observe all effects before retrying.
  await fixture.db.query(`ALTER TABLE protected_audit.membership_effects ADD CONSTRAINT reject_change
    CHECK (reason <> 'transition') NOT VALID`);
  try {
    await t.test('audit rollback / bounded failure', async () => assert.equal((await fixture.change(admin, suspend)).status, 503));
    await t.test('audit rollback / no notice dispatched', () => assert.equal(fixture.notices.length, notices));
    await t.test('audit rollback / active administrator', async () => assert.equal((await fixture.find(admin, backup)).status, 'active'));
    await t.test('audit rollback / session retained', async () => assert.equal((await fixture.post('organization/profile', backup)).status, 200));
    await t.test('audit rollback / pending offer retained', async () => assert.equal(await pendingCount(), 1));
    await t.test('audit rollback / failure recorded', async () =>
      assert.equal((await fixture.db.query(`SELECT FROM protected_audit.membership_effects
        WHERE target_id=$1 AND reason='unavailable'`, [backup.member])).rowCount, 1));
  } finally {
    await fixture.db.query('ALTER TABLE protected_audit.membership_effects DROP CONSTRAINT reject_change');
  }
}

async function suspendAdministrator(t: TestContext, fixture: ServerFixture, scenario: Scenario, notices: number) {
  const { admin, backup, firm, survivor, pending, separate, pendingCount, suspend } = scenario;
  fixture.setOutcome('unknown');
  const confirmed = await fixture.change(admin, suspend);
  assert.equal(confirmed.status, 200, 'administrator / authorized suspension after repair');
  await t.test('administrator / no internal notice in reply', async () => assert.equal(await receipt(confirmed), 'changed'));
  await t.test('administrator / exact retry is historical', async () =>
    assert.equal(await receipt(await fixture.change(admin, suspend)), 'replayed'));
  await t.test('administrator / unknown notice not resent', () => assert.equal(fixture.notices.length, notices + 1));
  await t.test('administrator / scoped notice', () => assert.ok(fixture.notices.at(-1)?.firm === firm));
  await t.test('administrator / bounded notification payload', () =>
    assert.ok(isDeepStrictEqual(Object.keys(fixture.notices.at(-1) ?? {}).sort(), ['firm', 'operation', 'reference'])));
  await t.test('administrator / next protected request denied', async () =>
    assert.equal((await fixture.post('admin/members', backup)).status, 410));
  await t.test('administrator / affected offer cancelled', async () => assert.equal(await pendingCount(), 0));
  await t.test('administrator / another sender’s offer remains pending', async () =>
    assert.equal((await fixture.db.query('SELECT FROM firm_access.staff_invitations WHERE id=$1 AND retired_at IS NULL', [separate])).rowCount, 1));
  await t.test('administrator / previously accepted membership retains access', async () =>
    assert.equal((await fixture.post('organization/profile', survivor)).status, 200));
  const { rows } = await fixture.db.query(`SELECT x.invitations_cancelled,x.reauthenticated,n.outcome
    FROM protected_audit.membership_effects x LEFT JOIN protected_audit.membership_notices n USING(receipt_id)
    WHERE x.target_id=$1 AND x.notification_required`, [backup.member]);
  assert.equal(rows.length, 1, 'administrator / one committed privileged receipt');
  await t.test('administrator / exact cancelled offer recorded', () => assert.ok(isDeepStrictEqual(rows[0].invitations_cancelled, [pending])));
  await t.test('administrator / successful MFA checked', () => assert.equal(rows[0].reauthenticated, true));
  await t.test('administrator / notice uncertainty protected', () => assert.equal(rows[0].outcome, 'unknown'));
}

async function restoreAdministrator(t: TestContext, fixture: ServerFixture, scenario: Scenario) {
  const { admin, backup, pendingCount, fresh } = scenario;
  const suspended = await fixture.find(admin, backup);
  await t.test('administrator / restoration without fresh proof denied', async () =>
    assert.equal((await fixture.change(admin, command(suspended, 'reactivate'))).status, 409));
  fixture.setOutcome('failed');
  assert.equal((await fixture.change(admin, command(suspended, 'reactivate', fresh))).status, 200,
    'administrator / same confirmed role restored');
  await t.test('administrator / restored role retains no prior access', async () =>
    assert.equal((await fixture.post('organization/entry', backup)).status, 403));
  await t.test('administrator / failed notice monitored', () => assert.equal(fixture.events.includes('membership.notice.failed'), true));
  await t.test('administrator / cancelled offer remains invalid', async () => assert.equal(await pendingCount(), 0));
}

async function removeSuspended(t: TestContext, fixture: ServerFixture, scenario: Scenario) {
  const { admin, backup, firm, fresh } = scenario;
  const active = await fixture.find(admin, backup);
  assert.equal((await fixture.change(admin, command(active, 'suspend', fresh))).status, 200,
    'administrator / restored membership can be suspended');
  const removing = command(await fixture.find(admin, backup), 'remove', fresh);
  assert.equal((await fixture.change(admin, removing)).status, 200, 'administrator / remove from suspended');
  await t.test('administrator / removed role cannot return', async () =>
    assert.equal((await fixture.change(admin, command(await fixture.find(admin, backup), 'reactivate', fresh))).status, 409));
  await t.test('administrator / old membership attribution survives address change', async () => {
    await fixture.db.query(`UPDATE firm_access.identities SET verified_email='new@example.test'
      WHERE organization_id=$1 AND subject=$2`, [firm, backup.subject]);
    assert.equal((await fixture.db.query(`SELECT FROM protected_audit.membership_effects WHERE target_id=$1
      AND target_email=$2 AND notification_required`, [backup.member, backup.email])).rowCount, 4);
  });
}

// Reuse the identical confirmation across denial, rollback and retry to
// verify which attempt changes access and dispatches a notice.
async function privileged(t: TestContext, fixture: ServerFixture) {
  const scenario = await suspensionScenario(fixture);
  await checkProofDenials(t, fixture, scenario);
  const notices = fixture.notices.length;
  await checkAuditRollback(t, fixture, scenario, notices);
  try {
    await suspendAdministrator(t, fixture, scenario, notices);
    await restoreAdministrator(t, fixture, scenario);
  } finally {
    fixture.setOutcome('accepted');
  }
  await removeSuspended(t, fixture, scenario);
}

async function removeActive(t: TestContext, fixture: ServerFixture) {
  const { admin, backup } = await fixture.team();
  const survivor = await fixture.staff(backup, 'Quinn');
  const offer = await fixture.issue(backup, 'pending@example.test');
  const independent = await fixture.issue(admin, 'another@example.test');
  const remove = command(await fixture.find(admin, backup), 'remove', await fixture.sign(admin));
  const before = fixture.notices.length;
  fixture.setOutcome('interrupt');
  try {
    assert.equal((await fixture.change(admin, remove)).status, 200, 'active removal / change confirmed despite notice outage');
  } finally {
    fixture.setOutcome('accepted');
  }
  await t.test('active removal / cannot sign in', async () =>
    assert.equal((await fixture.post('initial/sign-in', undefined, { token: await fixture.sign(backup) })).status, 403));
  await t.test('active removal / revoked immediately', async () =>
    assert.equal((await fixture.post('organization/profile', backup)).status, 410));
  await t.test('active removal / exact repeat does not mutate again', async () =>
    assert.equal(await receipt(await fixture.change(admin, remove)), 'replayed'));
  await t.test('active removal / terminated offer', async () => assert.equal((await fixture.db.query(
    'SELECT FROM firm_access.staff_invitations WHERE id=$1 AND retired_at IS NOT NULL AND accepted_at IS NULL',
    [offer])).rowCount, 1));
  await t.test('active removal / independent issuer retains offer', async () => assert.equal((await fixture.db.query(
    'SELECT FROM firm_access.staff_invitations WHERE id=$1 AND retired_at IS NULL', [independent])).rowCount, 1));
  await t.test('active removal / prior acceptance remains active', async () =>
    assert.equal((await fixture.post('organization/profile', survivor)).status, 200));
  await t.test('active removal / uncertain notice sent only once', () => assert.equal(fixture.notices.length, before + 1));
  await t.test('active removal / interruption leaves unknown evidence', async () =>
    assert.equal((await fixture.db.query(`SELECT n.outcome FROM protected_audit.membership_effects x
      JOIN protected_audit.membership_notices n USING(receipt_id)
      WHERE x.notification_required AND x.target_id=$1`, [backup.member])).rows[0]?.outcome, 'unknown'));
}

export { privileged, removeActive };
