import type { Pool } from 'pg';
import { identifier } from './identifier.ts';

// The home login can enter or end only the presented session. The database
// authorizes entry and commits its own receipt before returning the scope.
function organizationAccess(home: Pool) {
  return {
    async enter(digest: Buffer) {
      const { rows } = await home.query<Record<string, unknown>>(
        'SELECT firm, member, label, actor_role FROM firm_access.organization_entry($1)', [digest]);
      if (rows.length !== 1) return null;
      const { label: name, actor_role: role, member, firm } = rows[0];
      if (!identifier(firm) || !identifier(member) || role !== 'administrator' ||
          typeof name !== 'string' || !name.trim()) return null;
      return { name, role, member, firm };
    },
    async logout(digest: Buffer, member: string | undefined) {
      const { rows } = await home.query<{ ended: unknown }>(
        'SELECT firm_access.end_session($1,$2) AS ended', [digest, member]);
      return rows.length === 1 && rows[0].ended === true;
    },
  };
}

export { organizationAccess };
