import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import type { Pool } from 'pg';
import { now, type Firm, type MemberRoles } from '../../fixtures/members/administrator.ts';
import { accept, existingIdentity, issue, type AcceptedMembers, type AcceptedOffer, type Offer } from '../../fixtures/members/invitation.ts';

async function expiredOffer(t: TestContext, db: Pool, verifier: Pool, offer: Offer) {
  // Age a successfully dispatched offer, preserving its original lifetime.
  // Use a still-valid proof to isolate expiry from authentication failure.
  const { rows: [expired] } = await db.query(`
    UPDATE firm_access.staff_invitations i SET issued_at=i.issued_at-interval '2 hours',
      expires_at=i.expires_at-interval '2 hours'
    WHERE i.id=$1 AND i.retired_at IS NULL AND i.expires_at>clock_timestamp()
      AND EXISTS (SELECT FROM firm_access.staff_actions d WHERE d.invitation_id=i.id
        AND d.operation='issue' AND d.delivery='sent')
    RETURNING expires_at::text AS deadline,expires_at<=clock_timestamp() AS elapsed`, [offer.reference]);
  assert.ok(expired?.elapsed, 'expired offer / successful handoff and elapsed lifetime');
  await t.test('expired offer / no preview', async () =>
    assert.equal((await verifier.query('SELECT FROM firm_access.staff_context($1,$2,$3,$4)',
      [offer.firm.id,offer.reference,offer.subject,[offer.firm.id]])).rowCount, 0));
  await t.test('expired offer / valid proof cannot accept', async () =>
    assert.equal(await accept(verifier, offer) === null, true));
  const { rows: [state] } = await db.query(`
    SELECT i.expires_at::text=$2 AS unchanged, i.accepted_at IS NULL AS unused,
      NOT EXISTS (SELECT FROM firm_access.identities p WHERE p.organization_id=i.organization_id
        AND p.verified_email=i.work_email) AS no_identity,
      NOT EXISTS (SELECT FROM firm_access.memberships WHERE staff_invitation_id=i.id) AS no_membership,
      NOT EXISTS (SELECT FROM firm_access.sessions WHERE token_hash=$3) AS no_session,
      NOT EXISTS (SELECT FROM protected_audit.events WHERE invitation_id=i.id AND outcome='activated') AS no_receipt
    FROM firm_access.staff_invitations i WHERE i.id=$1`, [offer.reference,expired.deadline,offer.digest]);
  assert.ok(state, 'expired offer / original invitation retained');
  await t.test('expired offer / original deadline retained', () => assert.equal(state.unchanged, true));
  await t.test('expired offer / remains unconsumed', () => assert.equal(state.unused, true));
  await t.test('expired offer / no new identity', () => assert.equal(state.no_identity, true));
  await t.test('expired offer / no membership', () => assert.equal(state.no_membership, true));
  await t.test('expired offer / no session', () => assert.equal(state.no_session, true));
  await t.test('expired offer / no activation receipt', () => assert.equal(state.no_receipt, true));
}

// Reuse the same valid offer for the subsequent acceptance. Changing only
// the server rollout must not consume the invitation or disclose the firm.
async function checkRollout(t: TestContext, db: Pool, verifier: Pool, offer: Offer, excluded: Firm) {
  const { firm, reference, subject } = offer;
  const preview = async (included: string[]) => (await verifier.query(
    'SELECT FROM firm_access.staff_context($1,$2,$3,$4)', [firm.id,reference,subject,included])).rowCount;
  const denials = async () => (await db.query(`SELECT FROM protected_audit.staff_issuance
    WHERE operation='accept' AND outcome='denied' AND reason='authority'
      AND num_nonnulls(organization_id,actor_id,verified_email,actor_role,invitation_id,target_id)=0`)).rowCount;
  const prior = Number(await denials());
  await t.test('member rollout / excluded context is private', async () =>
    assert.equal(await preview([excluded.id]), 0));
  await t.test('member rollout / context denial omits claims', async () =>
    assert.equal(await denials(), prior + 1));
  await t.test('member rollout / explicit all-firm preview', async () => assert.equal(await preview(['all']), 1));
  await t.test('member rollout / mixed scope cannot opt all firms in', async () =>
    assert.equal(await preview(['all',excluded.id]), 0));
  await t.test('member rollout / allowed preview', async () => assert.equal(await preview([firm.id]), 1));
  const beforeSubmit = Number(await denials());
  await t.test('member rollout / withdrawal before acceptance denies grant', async () =>
    assert.equal(await accept(verifier, offer, now() + 300, [excluded.id]) === null, true));
  await t.test('member rollout / submission denial omits claims', async () =>
    assert.equal(await denials(), beforeSubmit + 1));
}

async function checkAcceptance(t: TestContext, db: Pool, { verifier, issuer, observer }: MemberRoles,
  firm: Firm, other: Firm): Promise<AcceptedMembers> {
  const offer = (address: string) => issue(issuer, observer, firm, address + '@example.test');
  await expiredOffer(t, db, verifier, await offer('Expired'));
  const first = await offer('New');
  await checkRollout(t, db, verifier, first, other);
  const email = 'Existing@example.test';
  const existing = await existingIdentity(db, firm, email);
  const { subject } = existing;
  const second = { ...await issue(issuer, observer, firm, email), subject };
  const before = async () => (await db.query("SELECT FROM protected_audit.staff_issuance WHERE operation='accept' AND outcome='denied'")).rowCount;
  const prior = await before();
  for (const [reason, attempt] of Object.entries({
    'foreign firm': { ...first, firm: other },
    'foreign tenant': { ...first, firm: { ...firm, tenant: other.tenant } },
    'case mismatch': { ...first, email: first.email.toLowerCase() },
    'different subject on established email': { ...second, subject: randomUUID() },
    'different email on established subject': { ...first, subject },
    'unconfirmed delivery': await issue(issuer, observer, firm, 'unknown@example.test', 'unknown'),
    'failed delivery': await issue(issuer, observer, firm, 'failed@example.test', 'failed'),
  })) {
    await t.test(reason + ' / no acceptance', async () => assert.equal(await accept(verifier, attempt) === null, true));
  }
  await t.test('expired proof / no acceptance', async () => assert.equal(await accept(verifier, first, now()) === null, true));
  await t.test('failed verification / bounded denial evidence', async () => assert.equal(await before(), Number(prior) + 8));
  await db.query('ALTER TABLE protected_audit.events RENAME TO unavailable_member_receipts');
  try {
    await t.test('acceptance / receipt outage blocks grant', async () => assert.equal(await accept(verifier, first) === null, true));
  } finally {
    await db.query('ALTER TABLE protected_audit.unavailable_member_receipts RENAME TO events');
  }
  await t.test('failed acceptance / outage is distinct from a policy denial', async () =>
    assert.equal((await db.query(`SELECT FROM protected_audit.staff_issuance WHERE operation='accept'
      AND outcome='denied' AND reason='unconfirmed'`)).rowCount, 1));
  await t.test('failed acceptance / no new identity', async () =>
    assert.equal((await db.query('SELECT FROM firm_access.identities WHERE organization_id=$1 AND verified_email=$2',
      [firm.id,first.email])).rowCount, 0));
  await t.test('failed acceptance / administrator alone', async () =>
    assert.equal((await db.query('SELECT FROM firm_access.memberships WHERE organization_id=$1', [firm.id])).rowCount, 1));
  await t.test('failed acceptance / no extra session', async () =>
    assert.equal((await db.query('SELECT FROM firm_access.sessions WHERE organization_id=$1', [firm.id])).rowCount, 1));
  const firstId = await accept(verifier, first);
  assert.ok(firstId, 'staff / first valid acceptance');
  const secondId = await accept(verifier, second);
  assert.ok(secondId, 'staff / verified existing identity acceptance');
  await t.test('staff / aggregate membership count', async () =>
    assert.equal((await db.query('SELECT DISTINCT id FROM firm_access.memberships WHERE organization_id=$1', [firm.id])).rowCount, 3));
  await t.test('staff / reuse exact identity', async () =>
    assert.equal((await db.query('SELECT identity_id FROM firm_access.memberships WHERE id=$1', [secondId])).rows[0]?.identity_id === existing.id, true));
  return { first: { ...first, member: firstId }, second: { ...second, member: secondId } };
}

async function checkAttributionAndIsolation(t: TestContext, db: Pool, { issuer, observer, verifier, home }: MemberRoles,
  first: AcceptedOffer, other: Firm) {
  const { firm, member } = first;
  await t.test('member / activation receipt preserves exact attribution', async () =>
    assert.equal((await db.query(`SELECT FROM protected_audit.events WHERE source='firm_access.accept_staff'
      AND actor_id=$1 AND organization_id=$2 AND actor_role='member' AND outcome='activated'
      AND invitation_id=$3 AND verified_email=$4`, [member,firm.id,first.reference,first.email])).rowCount, 1));
  await t.test('member / acceptance replay denied', async () =>
    assert.equal(await accept(verifier, { ...first, digest: randomBytes(32) }) === null, true));
  const separate = { ...await issue(issuer, observer, other, first.email), subject: first.subject };
  const foreign = await accept(verifier, separate);
  assert.ok(foreign, 'second firm / distinct accepted invitation');
  await t.test('second firm / same address and subject use distinct identities', async () =>
    assert.equal((await db.query('SELECT DISTINCT identity_id FROM firm_access.memberships WHERE id IN ($1,$2)', [member,foreign])).rowCount, 2));
  await t.test('second firm / first handle cannot read other profile', async () =>
    assert.equal((await home.query('SELECT FROM firm_access.own_profile($1,$2,$3)', [first.digest,foreign,[firm.id]])).rowCount, 0));
}

export { checkAcceptance, checkAttributionAndIsolation };
