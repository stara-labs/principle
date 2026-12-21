import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { Pool } from 'pg';
import { now, type Firm, type MemberRoles } from '../../fixtures/members/administrator.ts';
import { accept, deliveredOffer, signIn, type AcceptedMembers, type AcceptedOffer } from '../../fixtures/members/invitation.ts';

async function standing(t: TestContext, db: Pool, { issuer, verifier, home }: MemberRoles, offer: AcceptedOffer,
  kind: 'suspended' | 'removed') {
  const { firm, email, member } = offer;
  const prefix = kind + ' / ';
  const history = async () => (await db.query(`SELECT receipt_id,occurred_at,actor_id,outcome
    FROM protected_audit.events WHERE actor_id=$1 ORDER BY occurred_at,receipt_id`, [member])).rows;
  const original = await history();
  await db.query(`UPDATE firm_access.memberships SET active=false,
    removed_at=CASE WHEN $2 THEN clock_timestamp() END WHERE id=$1`, [member, kind === 'removed']);
  await t.test(prefix + 'normal issuance unavailable', async () =>
    assert.equal((await issuer.query("SELECT FROM firm_access.staff_action($1,$2,$3,'issue',NULL,$4)",
      [firm.digest, firm.id, randomUUID(), email])).rowCount, 0));
  // Check acceptance independently of the issuer's refusal above.
  const fresh = await deliveredOffer(db, offer);
  await t.test(prefix + 'fresh offer cannot reveal the label', async () =>
    assert.equal((await verifier.query('SELECT FROM firm_access.staff_context($1,$2,$3,$4)',
      [firm.id,fresh.reference,offer.subject,[firm.id]])).rowCount, 0));
  await t.test(prefix + 'fresh invitation cannot reactivate', async () =>
    assert.equal(await accept(verifier, fresh) === null, true));
  await t.test(prefix + 'fresh sign-in cannot reactivate', async () =>
    assert.equal((await signIn(verifier, offer, now())).member === null, true));
  await t.test(prefix + 'old session stays revoked', async () =>
    assert.equal((await home.query('SELECT FROM firm_access.own_profile($1,$2,$3)', [offer.digest,member,[firm.id]])).rowCount, 0));
  await t.test(prefix + 'no new session', async () =>
    assert.equal((await db.query('SELECT FROM firm_access.sessions WHERE membership_id=$1 AND revoked_at IS NULL', [member])).rowCount, 0));
  await t.test(prefix + 'original membership is the only one', async () =>
    assert.equal(isDeepStrictEqual((await db.query(`SELECT m.id FROM firm_access.memberships m JOIN firm_access.identities i
      ON i.id=m.identity_id WHERE i.organization_id=$1 AND i.verified_email=$2`, [firm.id,email])).rows, [{ id: member }]), true));
  await t.test(prefix + 'retained audit history', async () => assert.equal(isDeepStrictEqual(await history(), original), true));
  if (kind === 'removed') await t.test(prefix + 'removal is terminal', () =>
    assert.rejects(db.query('UPDATE firm_access.memberships SET active=true WHERE id=$1', [member]), /immutable/));
}

async function checkLifecycle(t: TestContext, db: Pool, roles: MemberRoles,
  { first, second }: AcceptedMembers, other: Firm) {
  const { verifier, home } = roles;
  // The trusted provider's auth_time has whole-second precision.
  await delay(1100);
  const administrator = { firm: other, subject: 'admin', email: 'administrator@example.test' };
  await t.test('administrator / excluded firm keeps its return path', async () =>
    assert.equal((await signIn(verifier, administrator, now(), [first.firm.id])).member === other.admin, true));
  await t.test('member / administrator-only return remains unavailable', async () =>
    assert.equal((await signIn(verifier, first, now(), 'legacy')).member === null, true));
  await t.test('member / excluded return cannot rotate', async () =>
    assert.equal((await signIn(verifier, first, now(), [other.id])).member === null, true));
  await t.test('member / excluded return preserves the active session', async () =>
    assert.equal((await db.query('SELECT FROM firm_access.sessions WHERE token_hash=$1 AND revoked_at IS NULL',
      [first.digest])).rowCount, 1));
  const renewed = await signIn(verifier, first, now());
  assert.equal(renewed.member === first.member, true, 'return / real member rotated');
  await t.test('member / old handle retired', async () =>
    assert.equal((await home.query('SELECT FROM firm_access.own_profile($1,$2,$3)', [first.digest,first.member,[first.firm.id]])).rowCount, 0));
  await t.test('member / return receipt', async () =>
    assert.equal((await db.query("SELECT FROM protected_audit.events WHERE actor_id=$1 AND outcome='signed_in'", [first.member])).rowCount, 1));
  await standing(t, db, roles, { ...first, digest: renewed.digest }, 'suspended');
  await standing(t, db, roles, second, 'removed');
}

export { checkLifecycle };
