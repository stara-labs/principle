import assert from 'node:assert/strict';
import type { Pool } from 'pg';

// A role change or suspension cannot eliminate a firm's last administrator.
// Only the disposable owner can establish this additional confirmed member.
async function addSecondAdmin(db: Pool, issuer: string) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows: [offer] } = await client.query(`INSERT INTO firm_access.staff_invitations
      (organization_id, issuer_id, work_email, issued_at, expires_at, accepted_at, retired_at)
      SELECT organization_id, id, 'backup@example.test', now(), now() + interval '5 minutes', now(), now()
        FROM firm_access.memberships WHERE id=$1
      RETURNING id, organization_id, work_email`, [issuer]);
    assert.ok(offer, 'additional administrator / confirmed invitation');
    const { rows: [identity] } = await client.query(`INSERT INTO firm_access.identities
      (organization_id, issuer, tenant, subject, verified_email)
      SELECT organization_id, issuer, tenant, 'backup', $2 FROM firm_access.identities
        WHERE id=(SELECT identity_id FROM firm_access.memberships WHERE id=$1)
      RETURNING id`, [issuer, offer.work_email]);
    assert.ok(identity, 'additional administrator / scoped identity');
    const { rows: [member] } = await client.query(`INSERT INTO firm_access.memberships
      (organization_id, staff_invitation_id, identity_id, role, display_name)
      VALUES ($1,$2,$3,'member','Backup') RETURNING id`, [offer.organization_id, offer.id, identity.id]);
    await client.query("UPDATE firm_access.memberships SET role='administrator' WHERE id=$1", [member.id]);
    await client.query('COMMIT');
  } finally {
    client.release(true);
  }
}

export { addSecondAdmin };
