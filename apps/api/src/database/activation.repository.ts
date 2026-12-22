import { rolloutFirms, type FirmEntitlement } from '../features.ts';
import type { Pool } from 'pg';
import { identifier, workEmail } from './identifier.ts';

type VerifiedInvitation = {
  organizationId: string;
  invitationId: string;
  approvalId: string;
  issuer: string;
  tenant: string;
  subject: string;
  email: string;
  exp: number;
  authenticatedAt: number;
  timedActivation: boolean;
};

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function matchesInvitation(row: Record<string, unknown>, firm: string, invitation: string) {
  return identifier(row.organization_id) && row.organization_id === firm &&
    identifier(row.invitation_id) && row.invitation_id === invitation;
}

function nonblank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validSubject(subject: string) {
  return !!subject.trim() && subject.isWellFormed() && !subject.includes('\0') && subject.length <= 128;
}

// The final context read selects the installed signature. Never retry the
// legacy call after a denial, missing grant or uncertain write.
function activationCommand(verified: VerifiedInvitation, digest: Buffer) {
  const { organizationId, invitationId, approvalId, issuer, tenant, subject, email, exp } = verified;
  const binding = [organizationId, invitationId, approvalId, issuer, tenant, subject, email];
  if (verified.timedActivation) {
    return {
      sql: 'SELECT firm_access.activate($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS membership',
      parameters: [...binding, verified.authenticatedAt, exp, digest],
    };
  }
  return {
    sql: 'SELECT firm_access.activate($1,$2,$3,$4,$5,$6,$7,$8,$9) AS membership',
    parameters: [...binding, exp, digest],
  };
}

// The verifier has function access only. No connection is held across provider calls.
function activationAccess(verifier: Pool, memberEntry?: FirmEntitlement) {
  return {
    async context(firm: string, invitation: string) {
      const { rows } = await verifier.query<Record<string, unknown>>(`
        SELECT organization_id, invitation_id, approval_id, project, tenant, work_email,
          to_regprocedure('firm_access.activate(uuid,uuid,uuid,text,text,text,text,bigint,bigint,bytea)') IS NOT NULL AS timed
        FROM firm_access.initial_context($1,$2)`, [firm, invitation]);
      if (rows.length !== 1 || !matchesInvitation(rows[0], firm, invitation)) return null;
      const { approval_id: approvalId, project, tenant, work_email: email } = rows[0];
      if (!identifier(approvalId) || !nonempty(project) || !nonempty(tenant) || !nonempty(email)) return null;
      if (typeof rows[0].timed !== 'boolean') return null;
      return { organizationId: firm, invitationId: invitation, approvalId, project, tenant, email, timedActivation: rows[0].timed };
    },
    async staffContext(firm: string, invitation: string, subject: string) {
      if (!memberEntry || !validSubject(subject)) return null;
      const { rows } = await verifier.query<Record<string, unknown>>(`
        SELECT organization_id, invitation_id, project, tenant, work_email, label
        FROM firm_access.staff_context($1,$2,$3,$4)`, [firm, invitation, subject, rolloutFirms(memberEntry)]);
      if (rows.length !== 1 || !matchesInvitation(rows[0], firm, invitation) || !memberEntry.includes(firm)) return null;
      const { project, tenant, work_email: email, label } = rows[0];
      if (!nonblank(project) ||
          typeof tenant !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(tenant) ||
          !workEmail(email) ||
          !nonblank(label)) return null;
      return { organizationId: firm, invitationId: invitation, project, tenant, email, label };
    },
    async acceptStaff(verified: ReturnProof & { organizationId: string; invitationId: string },
      digest: Buffer, displayName: string) {
      if (!memberEntry) return null;
      const { organizationId, invitationId, issuer, tenant, subject, email, authenticatedAt, exp } = verified;
      const { rows } = await verifier.query<{ membership: unknown }>(
        'SELECT firm_access.accept_staff($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS membership',
        [organizationId, invitationId, issuer, tenant, subject, email, authenticatedAt, exp, digest, displayName, rolloutFirms(memberEntry)]);
      return rows.length === 1 && identifier(rows[0].membership) ? rows[0].membership : null;
    },
    async label(organizationId: string, invitationId: string) {
      const { rows } = await verifier.query<{ label: unknown }>(
        'SELECT firm_access.initial_label($1,$2) AS label', [organizationId, invitationId]);
      const label = rows.length === 1 && rows[0].label;
      return nonblank(label) ? label : undefined;
    },
    // One autocommit statement owns the locked transition and required receipt.
    async activate(verified: VerifiedInvitation, digest: Buffer) {
      const { sql, parameters } = activationCommand(verified, digest);
      const { rows } = await verifier.query<{ membership: unknown }>(sql, parameters);
      return rows.length === 1 && identifier(rows[0].membership) ? rows[0].membership : null;
    },
  };
}

type ReturnProof = Pick<VerifiedInvitation, 'issuer' | 'tenant' | 'subject' | 'email' | 'exp'> & {
  authenticatedAt: number;
};

function signInCommand(proof: ReturnProof, digest: Buffer, memberEntry?: FirmEntitlement) {
  const { issuer, tenant, subject, email, authenticatedAt, exp } = proof;
  const parameters = [issuer, tenant, subject, email, authenticatedAt, exp, digest];
  if (memberEntry) {
    return {
      sql: 'SELECT firm_access.sign_in_with_members($1,$2,$3,$4,$5,$6,$7,$8) AS member',
      parameters: [...parameters, rolloutFirms(memberEntry)],
    };
  }
  return {
    sql: 'SELECT firm_access.sign_in($1,$2,$3,$4,$5,$6,$7) AS member',
    parameters,
  };
}

// A return never calls activation. The protected function atomically rotates
// this identity's prior handles and records its own receipt.
async function signIn(verifier: Pool, proof: ReturnProof, digest: Buffer, memberEntry?: FirmEntitlement) {
  const { sql, parameters } = signInCommand(proof, digest, memberEntry);
  const { rows } = await verifier.query<{ member: unknown }>(sql, parameters);
  return rows.length === 1 && identifier(rows[0].member);
}

export { activationAccess, signIn };
