import { enableTestFeatures } from '../access/test-features.ts';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { checkInitialInvitation, Login } from '../../api/initial-invitation.ts';

type Setup = Awaited<ReturnType<typeof checkInitialInvitation>>;
type Firm = { id: string; tenant: string; admin: string; digest: Buffer };
type MemberRoles = { verifier: Pool; home: Pool; issuer: Pool; observer: Pool };
const issuerName = 'https://securetoken.google.com/example-project';
const now = () => Math.floor(Date.now() / 1000);

// The parent owns the login pools and closes them even if migration or setup fails.
async function memberRoles(db: Pool, login: Login, issuer: Pool, observer: Pool): Promise<MemberRoles> {
  const verifier = await login('member_verifier');
  const home = await login('member_home');
  await db.query(`
    GRANT USAGE ON SCHEMA firm_access TO member_verifier;
    GRANT EXECUTE ON FUNCTION firm_access.activate(uuid,uuid,uuid,text,text,text,text,bigint,bigint,bytea) TO member_verifier`);
  return { verifier, home, issuer, observer };
}

// Use the normal initial invitation and activation path on the deployed schema.
async function administrator(db: Pool, setup: Setup, verifier: Pool, label: string): Promise<Firm> {
  const email = 'administrator@example.test';
  const { approval } = await setup.approve(email);
  await setup.verify(approval, label);
  const count = setup.mail.length;
  const receipt = await setup.issue(approval, setup.send);
  assert.equal(receipt?.status, 'accepted', 'membership fixture / confirmed administrator handoff');
  assert.equal(setup.mail.length, count + 1, 'membership fixture / new initial dispatch');
  const { firm, invitation } = setup.mail[count];
  const tenant = randomUUID();
  const digest = randomBytes(32);
  await db.query("INSERT INTO firm_access.identity_tenants VALUES ($1,'example-project',$2)", [firm, tenant]);
  await enableTestFeatures(db, firm, ['staffInvitations', 'memberEntry']);
  const { rows: [row] } = await verifier.query<{ admin: string | null }>(`
    SELECT firm_access.activate($1,$2,$3,$4,$5,'admin',$6,$7,$8,$9) AS admin`,
  [firm, invitation, approval, issuerName, tenant, email, now(), now() + 300, digest]);
  assert.ok(row.admin, 'membership fixture / committed initial administrator');
  return { id: firm, tenant, admin: row.admin, digest };
}

export { administrator, issuerName, memberRoles, now };
export type { Firm, MemberRoles, Setup };
