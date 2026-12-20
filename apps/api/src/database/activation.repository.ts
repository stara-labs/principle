import type { Pool } from 'pg';

type VerifiedInvitation = {
  organizationId: string;
  invitationId: string;
  approvalId: string;
  issuer: string;
  tenant: string;
  subject: string;
  email: string;
  exp: number;
};

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
}

// The verifier has function access only. No connection is held across provider calls.
function activationAccess(verifier: Pool) {
  return {
    async context(firm: string, invitation: string) {
      const { rows } = await verifier.query<Record<string, unknown>>(`
        SELECT organization_id, invitation_id, approval_id, project, tenant, work_email
        FROM firm_access.initial_context($1,$2)`, [firm, invitation]);
      if (rows.length !== 1) return null;
      const { organization_id, invitation_id, approval_id: approvalId, project, tenant, work_email: email } = rows[0];
      if (!identifier(organization_id) || organization_id !== firm || !identifier(invitation_id) ||
          invitation_id !== invitation || !identifier(approvalId) || typeof project !== 'string' || !project ||
          typeof tenant !== 'string' || !tenant || typeof email !== 'string' || !email) return null;
      return { organizationId: firm, invitationId: invitation, approvalId, project, tenant, email };
    },
    async label(organizationId: string, invitationId: string) {
      const { rows } = await verifier.query<{ label: unknown }>(
        'SELECT firm_access.initial_label($1,$2) AS label', [organizationId, invitationId]);
      const label = rows.length === 1 && rows[0].label;
      return typeof label === 'string' && label.trim() ? label : undefined;
    },
    // One autocommit statement owns the locked transition and required receipt.
    async activate(verified: VerifiedInvitation, digest: Buffer) {
      const { organizationId, invitationId, approvalId, issuer, tenant, subject, email, exp } = verified;
      const { rows } = await verifier.query<{ membership: unknown }>(
        'SELECT firm_access.activate($1,$2,$3,$4,$5,$6,$7,$8,$9) AS membership',
        [organizationId, invitationId, approvalId, issuer, tenant, subject, email, exp, digest]);
      return rows.length === 1 && identifier(rows[0].membership) ? rows[0].membership : null;
    },
  };
}

export { activationAccess };
