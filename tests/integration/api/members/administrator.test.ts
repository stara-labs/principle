import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Pool } from 'pg';
import type { Firm, MemberRoles } from '../../fixtures/members/administrator.ts';
import { accept, issue } from '../../fixtures/members/invitation.ts';
import { ordered } from '../../fixtures/members/transactions.ts';

async function checkAdministrator(t: TestContext, db: Pool, { issuer, observer, verifier, home }: MemberRoles,
  firm: Firm) {
  const normal = await issue(issuer, observer, firm, 'Normal@example.test');
  const backup = await accept(verifier, normal);
  assert.ok(backup, 'lifecycle / new first-time acceptance still succeeds');
  for (const [operation, sql] of [
    ['suspension','UPDATE firm_access.memberships SET active=false WHERE id=$1'],
    ['removal','UPDATE firm_access.memberships SET active=false,removed_at=now() WHERE id=$1'],
    ['demotion',"UPDATE firm_access.memberships SET role='member' WHERE id=$1"],
  ]) {
    await t.test('sole administrator / prevent ' + operation, () =>
      assert.rejects(db.query(sql, [firm.admin]), /last active administrator/));
  }

  // Disposable owner models a separately authorized role promotion. No
  // lifecycle command or corresponding role grant is part of this migration.
  await db.query("UPDATE firm_access.memberships SET role='administrator' WHERE id=$1", [backup]);
  const pending = await issue(issuer, observer, firm, 'Waiting@example.test');
  const [change, observed] = await ordered(db, db, home,
    client => client.query("UPDATE firm_access.memberships SET role='member' WHERE id=$1", [firm.admin]),
    client => client.query('SELECT actor_role FROM firm_access.own_profile($1,$2,$3)', [firm.digest,firm.admin,[firm.id]]));
  assert.equal(change.rowCount, 1, 'role update / committed before waiting profile');
  await t.test('role update / profile reads current role after lock wait', () =>
    assert.equal(observed.rows[0]?.actor_role, 'member'));
  await db.query("UPDATE firm_access.memberships SET role='administrator' WHERE id=$1", [firm.admin]);
  const [changed, refused] = await ordered(db, db, db,
    client => client.query('UPDATE firm_access.memberships SET active=false WHERE id=$1', [firm.admin]),
    client => client.query("UPDATE firm_access.memberships SET role='member' WHERE id=$1", [backup])
      .then(() => false, (error: unknown) => error instanceof Error && error.message === 'last active administrator'));
  const issuerState = await db.query('SELECT active FROM firm_access.memberships WHERE id=$1', [firm.admin]);
  assert.equal(issuerState.rows[0]?.active, false, 'issuer suspension / committed cutoff required before acceptance');
  await t.test('concurrent administrator changes / first suspension succeeds', () => assert.equal(changed.rowCount, 1));
  await t.test('concurrent administrator changes / final demotion refused', () => assert.equal(refused, true));
  await t.test('issuer suspension / pending invitation becomes unavailable', async () =>
    assert.equal(await accept(verifier, pending) === null, true));
  await t.test('issuer suspension / pending invitation retired', async () =>
    assert.equal((await db.query('SELECT FROM firm_access.staff_invitations WHERE id=$1 AND retired_at IS NOT NULL',
      [pending.reference])).rowCount, 1));
  await t.test('issuer suspension / old administrator session revoked', async () =>
    assert.equal((await home.query('SELECT FROM firm_access.organization_entry($1)', [firm.digest])).rowCount, 0));
  await t.test('issuer suspension / accepted membership remains active', async () =>
    assert.equal((await home.query('SELECT FROM firm_access.own_profile($1,$2,$3)', [normal.digest,backup,[firm.id]])).rowCount, 1));
}

export { checkAdministrator };
