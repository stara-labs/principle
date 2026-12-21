import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import type { Pool } from 'pg';
import type { Firm, MemberRoles } from '../../fixtures/members/administrator.ts';
import { accept, cancel, issue, type Connection, type Offer } from '../../fixtures/members/invitation.ts';
import { ordered } from '../../fixtures/members/transactions.ts';

async function race(t: TestContext, db: Pool, issuer: Pool, verifier: Pool, offer: Offer,
  first: 'cancel' | 'accept' | 'duplicate') {
  const request = randomUUID();
  const prefix = first + ' first / ';
  const cancelFirst = first === 'cancel';
  const confirm = (c: Connection) => accept(c, offer);
  const retire = (c: Connection) => cancel(c, offer, request);
  if (first === 'duplicate') {
    const outcomes = await ordered(db, verifier, verifier, confirm,
      c => accept(c, { ...offer, digest: randomBytes(32) }));
    await t.test(prefix + 'exactly one successful acceptance', () => assert.equal(outcomes.filter(Boolean).length, 1));
  } else {
    const [accepted, cancelled] = cancelFirst
      ? await ordered(db, issuer, verifier, retire, confirm).then(([cancelled, accepted]) => [accepted, cancelled] as const)
      : await ordered(db, verifier, issuer, confirm, retire);
    await t.test(prefix + 'acceptance outcome', () => assert.equal(Boolean(accepted), !cancelFirst));
    await t.test(prefix + 'cancellation confirmation', () => assert.equal(cancelled, cancelFirst));
    await t.test(prefix + 'cancellation retry', async () => assert.equal(await retire(issuer), cancelFirst));
  }
  await t.test(prefix + 'acceptance retry denied', async () => assert.equal(await confirm(verifier) === null, true));
  const { rows: [state] } = await db.query(`SELECT
    i.accepted_at IS NOT NULL AS accepted, i.retired_at IS NOT NULL AS retired,
    (SELECT count(*)::int FROM firm_access.memberships WHERE staff_invitation_id=i.id) AS members,
    (SELECT count(*)::int FROM firm_access.sessions s JOIN firm_access.memberships m ON m.id=s.membership_id
      WHERE m.staff_invitation_id=i.id) AS sessions,
    (SELECT count(*)::int FROM protected_audit.events WHERE invitation_id=i.id AND outcome='activated') AS receipts,
    (SELECT count(*)::int FROM protected_audit.staff_issuance WHERE invitation_id=i.id AND outcome='cancelled') AS cancellations
    FROM firm_access.staff_invitations i WHERE i.id=$1`, [offer.reference]);
  assert.ok(state, prefix + 'original invitation retained');
  await t.test(prefix + 'offer retired', () => assert.equal(state.retired, true));
  await t.test(prefix + 'committed acceptance', () => assert.equal(state.accepted, !cancelFirst));
  await t.test(prefix + 'membership count', () => assert.equal(state.members, Number(!cancelFirst)));
  await t.test(prefix + 'session count', () => assert.equal(state.sessions, Number(!cancelFirst)));
  await t.test(prefix + 'activation evidence', () => assert.equal(state.receipts, Number(!cancelFirst)));
  await t.test(prefix + 'cancellation evidence', () => assert.equal(state.cancellations, Number(cancelFirst)));
}

async function checkRaces(t: TestContext, db: Pool, { issuer, observer, verifier }: MemberRoles, firm: Firm) {
  for (const mode of ['cancel', 'accept', 'duplicate'] as const) {
    const offer = await issue(issuer, observer, firm, mode + '@example.test');
    await race(t, db, issuer, verifier, offer, mode);
  }
}

export { checkRaces };
