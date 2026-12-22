import { rolloutFirms, type FirmEntitlement, type FirmFeatures } from '../features.ts';
import type { Pool } from 'pg';
import { identifier, workEmail } from './identifier.ts';

function authorizedScope(rows: Record<string, unknown>[], memberEntry?: FirmEntitlement) {
  if (rows.length !== 1) return null;
  const { label: name, actor_role: role, member, firm } = rows[0];
  if (!identifier(firm) || !identifier(member) || typeof name !== 'string' || !name.trim() ||
      !(role === 'administrator' || (memberEntry?.includes(firm) && role === 'member'))) return null;
  return { name, role, member, firm };
}

// The feature decisions and entry receipt share one verified session and
// transaction. Keep these values separate from the public entry response.
async function managedEntry(home: Pool, digest: Buffer, memberEntry?: FirmEntitlement) {
  const { rows } = await home.query<Record<string, unknown>>(`
    SELECT firm, member, label, actor_role, invitations, profiles, management
    FROM firm_access.organization_features($1,$2)`, [digest, memberEntry ? rolloutFirms(memberEntry) : []]);
  const entry = authorizedScope(rows, memberEntry);
  if (!entry) return null;
  const { invitations, profiles, management } = rows[0];
  if (typeof invitations !== 'boolean' || typeof profiles !== 'boolean' || typeof management !== 'boolean') return null;
  if (entry.role === 'member' && !profiles) return null;
  const current: FirmFeatures = {
    staffInvitations: invitations, memberEntry: profiles, membershipManagement: management,
  };
  return { entry, current };
}

function entryCommand(digest: Buffer, memberEntry?: FirmEntitlement) {
  if (memberEntry) {
    return {
      sql: 'SELECT firm, member, label, actor_role FROM firm_access.organization_entry_with_members($1,$2)',
      parameters: [digest, rolloutFirms(memberEntry)],
    };
  }
  return {
    sql: 'SELECT firm, member, label, actor_role FROM firm_access.organization_entry($1)',
    parameters: [digest],
  };
}

// The home login can only act on the presented session. The database
// authorizes entry and commits its own receipt before returning the scope.
function organizationAccess(home: Pool, memberEntry?: FirmEntitlement) {
  return {
    async enter(digest: Buffer, managed = false) {
      if (managed) return managedEntry(home, digest, memberEntry);
      const { sql, parameters } = entryCommand(digest, memberEntry);
      const { rows } = await home.query<Record<string, unknown>>(sql, parameters);
      const entry = authorizedScope(rows, memberEntry);
      return entry && { entry, current: undefined };
    },
    async profile(digest: Buffer, expected: string) {
      if (!memberEntry || !identifier(expected)) return null;
      const { rows } = await home.query<Record<string, unknown>>(`
        SELECT firm, member, label, actor_role, display_name, work_email
        FROM firm_access.own_profile($1,$2,$3)`, [digest, expected, rolloutFirms(memberEntry)]);
      const scope = authorizedScope(rows, memberEntry);
      if (!scope || scope.member !== expected || !memberEntry.includes(scope.firm)) return null;
      const { display_name: displayName, work_email: email } = rows[0];
      if (typeof displayName !== 'string' || !displayName.trim() ||
          !workEmail(email)) return null;
      return { name: scope.name, role: scope.role, displayName, email };
    },
    async logout(digest: Buffer, member: string | undefined) {
      const { rows } = await home.query<{ ended: unknown }>(
        'SELECT firm_access.end_session($1,$2) AS ended', [digest, member]);
      return rows.length === 1 && rows[0].ended === true;
    },
  };
}

export { organizationAccess };
