import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { issuerName, now, type Firm } from './administrator.ts';

type Connection = Pick<PoolClient, 'query'>;
type Offer = { firm: Firm; reference: string; email: string; subject: string; digest: Buffer };
type AcceptedOffer = Offer & { member: string };
type AcceptedMembers = { first: AcceptedOffer; second: AcceptedOffer };

async function existingIdentity(db: Pool, firm: Firm, email: string) {
  const subject = randomUUID();
  const { rows: [existing] } = await db.query<{ id: string }>(`INSERT INTO firm_access.identities
    (organization_id,issuer,tenant,subject,verified_email) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
  [firm.id, issuerName, firm.tenant, subject, email]);
  assert.ok(existing?.id, 'offer / existing identity required');
  return { id: existing.id, subject };
}

// Stage a sent offer for a member who can no longer receive one through the issuer.
async function deliveredOffer(db: Pool, offer: Offer): Promise<Offer> {
  const { firm, email } = offer;
  const { rows: [fresh] } = await db.query<{ id: string }>(`INSERT INTO firm_access.staff_invitations
    (organization_id,issuer_id,work_email,issued_at,expires_at)
    VALUES ($1,$2,$3,clock_timestamp(),clock_timestamp()+interval '10 minutes') RETURNING id`, [firm.id,firm.admin,email]);
  assert.ok(fresh?.id, 'offer / pending invitation required');
  await db.query(`INSERT INTO firm_access.staff_actions
    (organization_id,actor_id,request_id,operation,invitation_id,attempt_id,delivery,observed_at)
    VALUES ($1,$2,gen_random_uuid(),'issue',$3,gen_random_uuid(),'sent',clock_timestamp())`, [firm.id,firm.admin,fresh.id]);
  return { ...offer, reference: fresh.id, digest: randomBytes(32) };
}

async function issue(issuer: Pool, observer: Pool, firm: Firm, email: string, outcome = 'sent'): Promise<Offer> {
  const { rows: [command] } = await issuer.query<{ reference: string; dispatch: string; correlation: string }>(
    "SELECT * FROM firm_access.staff_action($1,$2,$3,'issue',NULL,$4)", [firm.digest, firm.id, randomUUID(), email]);
  assert.ok(command?.dispatch, 'offer / committed issuer dispatch');
  const delivery = await issuer.query('SELECT * FROM firm_access.staff_delivery($1,$2)', [command.dispatch, command.correlation]);
  const row = delivery.rows[0];
  assert.ok(row && row.firm === firm.id && row.reference === command.reference &&
    row.tenant === firm.tenant && row.email === email, 'offer / delivery bound to the exact intended recipient');
  const status = await observer.query('SELECT firm_access.finish_staff_send($1,$2) AS result', [command.dispatch, outcome]);
  assert.equal(status.rows[0].result, outcome, 'offer / committed delivery observation');
  return { firm, reference: command.reference, email, subject: randomUUID(), digest: randomBytes(32) };
}

async function accept(connection: Connection, offer: Offer, expires = now() + 300, included = [offer.firm.id]) {
  const { firm, reference, subject, email, digest } = offer;
  const { rows: [row] } = await connection.query<{ member: string | null }>(
    "SELECT firm_access.accept_staff($1,$2,$3,$4,$5,$6,$7,$8,$9,'Synthetic Member',$10) AS member",
    [firm.id, reference, issuerName, firm.tenant, subject, email, now() - 5, expires, digest, included]);
  return row.member;
}

async function cancel(connection: Connection, offer: Offer, request: string) {
  const result = await connection.query("SELECT * FROM firm_access.staff_action($1,$2,$3,'cancel',$4,NULL)",
    [offer.firm.digest, offer.firm.id, request, offer.reference]);
  return result.rows[0]?.reference === offer.reference;
}

async function signIn(verifier: Pool, identity: Pick<Offer, 'firm' | 'subject' | 'email'>, timestamp: number,
  scope: string[] | 'legacy' = [identity.firm.id]) {
  const digest = randomBytes(32);
  const proof = [issuerName, identity.firm.tenant, identity.subject, identity.email, timestamp, timestamp + 300, digest];
  const { rows: [row] } = scope === 'legacy'
    ? await verifier.query('SELECT firm_access.sign_in($1,$2,$3,$4,$5,$6,$7) AS member', proof)
    : await verifier.query('SELECT firm_access.sign_in_with_members($1,$2,$3,$4,$5,$6,$7,$8) AS member', [...proof,scope]);
  return { member: row.member as string | null, digest };
}

export { accept, cancel, deliveredOffer, existingIdentity, issue, signIn };
export type { AcceptedMembers, AcceptedOffer, Connection, Offer };
