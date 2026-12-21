import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import type { Pool } from 'pg';
import type { MemberRoles } from '../../fixtures/members/administrator.ts';
import type { AcceptedMembers } from '../../fixtures/members/invitation.ts';

async function checkGrants(t: TestContext, db: Pool, roles: MemberRoles) {
  await db.query(`
    GRANT EXECUTE ON FUNCTION firm_access.staff_context(uuid,uuid,text,text[]),
      firm_access.accept_staff(uuid,uuid,text,text,text,text,bigint,bigint,bytea,text,text[]),
      firm_access.sign_in_with_members(text,text,text,text,bigint,bigint,bytea,text[]),
      firm_access.sign_in(text,text,text,text,bigint,bigint,bytea) TO member_verifier;
    GRANT USAGE ON SCHEMA firm_access TO member_home;
    GRANT EXECUTE ON FUNCTION firm_access.organization_entry_with_members(bytea,text[]),
      firm_access.organization_entry(bytea), firm_access.own_profile(bytea,uuid,text[]),
      firm_access.request_context(bytea,text,uuid) TO member_home`);
  for (const [name, pool] of Object.entries(roles)) {
    await t.test(name + ' / no direct membership reads', () =>
      assert.rejects(pool.query('SELECT * FROM firm_access.memberships'), { code: '42501' }));
    await t.test(name + ' / cannot read audit history', () =>
      assert.rejects(pool.query('SELECT * FROM protected_audit.events'), { code: '42501' }));
    await t.test(name + ' / no direct rotation', () =>
      assert.rejects(pool.query(`SELECT firm_access.rotate_session(
        'issuer','tenant','subject','email',1,2,$1,ARRAY['all'])`, [randomBytes(32)]), { code: '42501' }));
    if (name !== 'verifier') await t.test(name + ' / no staff acceptance', () =>
      assert.rejects(pool.query("SELECT firm_access.accept_staff($1,$2,'issuer','tenant','subject','email',1,2,$3,'name',ARRAY['all'])",
        [randomUUID(), randomUUID(), randomBytes(32)]), { code: '42501' }));
    if (name !== 'home') await t.test(name + ' / no profile access', () =>
      assert.rejects(pool.query('SELECT * FROM firm_access.own_profile(NULL,NULL,NULL)'), { code: '42501' }));
  }
}

async function checkMemberAccess(t: TestContext, db: Pool, { home, issuer }: MemberRoles, members: AcceptedMembers) {
  const { first, second } = members;
  const { firm } = first;
  const entries = [
    { id: firm.admin, digest: firm.digest, role: 'administrator', name: 'Synthetic Administrator',
      email: 'administrator@example.test' },
    { id: first.member, digest: first.digest, role: 'member', name: 'Synthetic Member', email: first.email },
    { id: second.member, digest: second.digest, role: 'member', name: 'Synthetic Member', email: second.email },
  ];
  for (const [index, entry] of entries.entries()) {
    const prefix = 'upgraded firm / member ' + index + ' / ';
    const { id, digest, role, email, name } = entry;
    const expected = { firm: firm.id, member: id, label: 'Cedar Example', actor_role: role };
    await t.test(prefix + 'correct home', async () =>
      assert.equal(isDeepStrictEqual((await home.query(
        'SELECT * FROM firm_access.organization_entry_with_members($1,$2)', [digest,[firm.id]])).rows, [expected]), true));
    await t.test(prefix + 'excluded firm retains administrator entry only', async () =>
      assert.equal((await home.query('SELECT FROM firm_access.organization_entry_with_members($1,$2)',
        [digest,[]])).rowCount, Number(role === 'administrator')));
    await t.test(prefix + 'excluded firm has no profile view', async () =>
      assert.equal((await home.query('SELECT FROM firm_access.own_profile($1,$2,$3)', [digest,id,[]])).rowCount, 0));
    await t.test(prefix + 'own profile fields only', async () => {
      const { rows } = await home.query('SELECT * FROM firm_access.own_profile($1,$2,$3)', [digest,id,[firm.id]]);
      assert.equal(isDeepStrictEqual(rows, [{ ...expected, display_name: name, work_email: email }]), true);
    });
    await t.test(prefix + 'wrong membership denied', async () =>
      assert.equal((await home.query('SELECT FROM firm_access.own_profile($1,$2,$3)', [digest,id === first.member ? second.member : first.member,[firm.id]])).rowCount, 0));
    await t.test(prefix + 'legacy entry stays administrator only', async () =>
      assert.equal((await home.query('SELECT FROM firm_access.organization_entry($1)', [digest])).rowCount, Number(index === 0)));
    await t.test(prefix + 'directory restricted to administrator', async () =>
      assert.equal((await home.query("SELECT FROM firm_access.request_context($1,'read-staff-directory',$2)", [digest,firm.id])).rowCount,
        Number(index === 0)));
    await t.test(prefix + 'original session limits', async () =>
      assert.equal((await db.query(`SELECT FROM firm_access.sessions WHERE membership_id=$1 AND token_hash=$2 AND revoked_at IS NULL
        AND idle_until=started_at+interval '1 hour' AND hard_until=started_at+interval '8 hours'`, [id,digest])).rowCount, 1));
  }
  await t.test('member / no pending list', async () =>
    assert.equal((await issuer.query('SELECT FROM firm_access.pending_staff($1)', [first.digest])).rowCount, 0));
  await t.test('member / no staff issuance', async () =>
    assert.equal((await issuer.query("SELECT FROM firm_access.staff_action($1,$2,$3,'issue',NULL,'denied@example.test')",
      [first.digest, firm.id, randomUUID()])).rowCount, 0));
  await t.test('member / attributed issuance denial', async () =>
    assert.equal((await db.query(`SELECT FROM protected_audit.staff_issuance WHERE operation='issue'
      AND actor_id=$1 AND organization_id=$2 AND actor_role='member' AND outcome='denied'`, [first.member,firm.id])).rowCount, 1));
}

export { checkGrants, checkMemberAccess };
