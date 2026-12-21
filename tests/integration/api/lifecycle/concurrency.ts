import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import type { PoolClient } from 'pg';
import { command, competingChanges, issuerName, now, type ServerFixture } from '../../fixtures/access/lifecycle.ts';
import { ordered } from '../../fixtures/members/transactions.ts';

async function competingAdministrators(t: TestContext, fixture: ServerFixture) {
  const { admin, backup, firm } = await fixture.team();
  const suspendBackup = command(await fixture.find(admin, backup), 'suspend', await fixture.sign(admin));
  const removeAdmin = command(await fixture.find(backup, admin), 'remove', await fixture.sign(backup));
  const actions = await competingChanges('competing administrators',
    fixture.change(admin, suspendBackup), fixture.change(backup, removeAdmin));
  await t.test('competing administrators / exactly one success', () =>
    assert.equal(actions.filter(response => response.status === 200).length, 1));
  await t.test('competing administrators / one active administrator retained', async () =>
    assert.equal((await fixture.db.query(`SELECT FROM firm_access.memberships
      WHERE organization_id=$1 AND role='administrator' AND active`, [firm])).rowCount, 1));
}

async function issuerScenario(fixture: ServerFixture) {
  const team = await fixture.team();
  const email = 'race@example.test';
  const offer = await fixture.issue(team.backup, email);
  const target = await fixture.find(team.admin, team.backup);
  const suspend = async (client: PoolClient) => (await client.query(`
    SELECT outcome FROM firm_access.change_membership($1,$2,$3,$4,'administrator',$5,'suspend',$6,$7,$8,$9,$10,$11,$12)`,
  [team.admin.digest, team.admin.member, target.id, target.version, randomUUID(), issuerName, team.admin.tenant,
    team.admin.subject, team.admin.email, now(), now() + 600, [team.firm]])).rows[0]?.outcome;
  return { team, email, offer, suspend };
}

async function delayedCutoff(t: TestContext, fixture: ServerFixture) {
  const { manager } = fixture.logins;
  const { team, offer, suspend } = await issuerScenario(fixture);
  const current = await fixture.issue(team.backup, 'current@example.test');
  // Advance fixture deadlines only after pg_blocking_pids proves that
  // the live suspension statement has started and is waiting on the firm.
  const [, changed] = await ordered(fixture.db, fixture.db, manager,
    leader => leader.query('SELECT FROM firm_access.organizations WHERE id=$1 FOR NO KEY UPDATE', [team.firm]),
    suspend, async leader => {
      await leader.query('UPDATE firm_access.staff_invitations SET expires_at=clock_timestamp() WHERE id=$1', [offer]);
      await leader.query('UPDATE firm_access.staff_invitations SET issued_at=clock_timestamp() WHERE id=$1', [current]);
    });
  assert.equal(changed, 'changed', 'delayed cutoff / committed suspension after deadline');
  await t.test('delayed cutoff / expired offer is not retired', async () => assert.equal((await fixture.db.query(
    'SELECT FROM firm_access.staff_invitations WHERE id=$1 AND expires_at<=clock_timestamp() AND retired_at IS NULL',
    [offer])).rowCount, 1));
  await t.test('delayed cutoff / current offer retired with session after issuance', async () =>
    assert.equal((await fixture.db.query(`SELECT FROM firm_access.staff_invitations i JOIN firm_access.sessions s
      ON s.organization_id=i.organization_id AND s.membership_id=i.issuer_id
      WHERE i.id=$1 AND i.retired_at>=i.issued_at AND i.retired_at=s.revoked_at`, [current])).rowCount, 1));
  await t.test('delayed cutoff / evidence records only the actual cancellation', async () =>
    assert.equal((await fixture.db.query(`SELECT FROM protected_audit.membership_effects
      WHERE target_id=$1 AND invitations_cancelled=ARRAY[$2::uuid]`, [team.backup.member,current])).rowCount, 1));
}

async function raceAcceptance(t: TestContext, fixture: ServerFixture, first: 'accept' | 'suspend') {
  const { manager, verifier } = fixture.logins;
  const { team, email, offer, suspend } = await issuerScenario(fixture);
  const accept = async (client: PoolClient) => (await client.query(`
    SELECT firm_access.accept_staff($1,$2,$3,$4,'race',$5,$6,$7,$8,'Race',$9) AS id`,
  [team.firm, offer, issuerName, team.admin.tenant, email, now(), now() + 600, randomBytes(32), [team.firm]])).rows[0].id;
  const [accepted, changed] = first === 'accept' ? await ordered(fixture.db, verifier, manager, accept, suspend)
    : (await ordered(fixture.db, manager, verifier, suspend, accept)).toReversed();
  const prefix = 'issuer race / ' + first + ' commits first / ';
  await t.test(prefix + 'suspension committed', () => assert.equal(changed, 'changed'));
  await t.test(prefix + 'acceptance matches ordering', () => assert.equal(Boolean(accepted), first === 'accept'));
  await t.test(prefix + 'retained active sessions', async () =>
    assert.equal((await fixture.db.query(`SELECT FROM firm_access.memberships m JOIN firm_access.sessions s ON s.membership_id=m.id
      WHERE m.staff_invitation_id=$1 AND m.active AND s.revoked_at IS NULL`, [offer])).rowCount, Number(first === 'accept')));
  await t.test(prefix + 'only unaccepted offer in cancellation evidence', async () =>
    assert.equal((await fixture.db.query(`SELECT FROM protected_audit.membership_effects
      WHERE target_id=$1 AND $2=ANY(invitations_cancelled)`, [team.backup.member, offer])).rowCount, Number(first === 'suspend')));
}

async function concurrency(t: TestContext, fixture: ServerFixture) {
  await competingAdministrators(t, fixture);
  await raceAcceptance(t, fixture, 'accept');
  await raceAcceptance(t, fixture, 'suspend');
  await delayedCutoff(t, fixture);
}

export { concurrency };
