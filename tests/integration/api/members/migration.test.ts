import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import type { Pool } from 'pg';
import { checkDrift } from '../../fixtures/postgres/drift.ts';
import type { Firm } from '../../fixtures/members/administrator.ts';

async function checkMemberSchema(t: TestContext, db: Pool, runner: Pool, firm: Firm) {
  const history = async () => (await db.query(`
    SELECT m.id,m.invitation_id,m.identity_id,m.role,m.active,e.receipt_id,e.occurred_at,e.outcome
    FROM firm_access.memberships m JOIN protected_audit.events e
      ON e.organization_id=m.organization_id AND e.actor_id=m.id AND e.invitation_id=m.invitation_id
    WHERE m.id=$1 AND e.outcome='activated'`, [firm.admin])).rows;
  const original = await history();
  assert.equal(original.length, 1, 'members / existing administrator activation receipt');
  await checkDrift(t, db, runner, 'members', [
    ['sender reading sessions',
      'GRANT SELECT ON firm_access.sessions TO principle_staff_sender',
      'REVOKE SELECT ON firm_access.sessions FROM principle_staff_sender'],
    ['unexpected grant on scoped invitation read',
      'GRANT EXECUTE ON FUNCTION firm_access.pending_staff(bytea,text,text,uuid[]) TO principle_staging_runtime',
      'REVOKE EXECUTE ON FUNCTION firm_access.pending_staff(bytea,text,text,uuid[]) FROM principle_staging_runtime'],
    ['unexpected grant on dispatch lookup',
      'GRANT EXECUTE ON FUNCTION firm_access.staff_delivery(uuid,uuid) TO principle_staging_runtime',
      'REVOKE EXECUTE ON FUNCTION firm_access.staff_delivery(uuid,uuid) FROM principle_staging_runtime'],
    ['unexpected grant on member rotation',
      'GRANT EXECUTE ON FUNCTION firm_access.rotate_session(text,text,text,text,bigint,bigint,bytea,text[]) TO principle_staging_runtime',
      'REVOKE EXECUTE ON FUNCTION firm_access.rotate_session(text,text,text,text,bigint,bigint,bytea,text[]) FROM principle_staging_runtime'],
    ['disabled membership guard',
      'ALTER TABLE firm_access.memberships DISABLE TRIGGER guard_membership',
      'ALTER TABLE firm_access.memberships ENABLE TRIGGER guard_membership'],
    ['disabled session revocation',
      'ALTER TABLE firm_access.memberships DISABLE TRIGGER invalidate_member',
      'ALTER TABLE firm_access.memberships ENABLE TRIGGER invalidate_member'],
    ['changed guard events',
      `DROP TRIGGER guard_membership ON firm_access.memberships;
       CREATE TRIGGER guard_membership BEFORE INSERT OR UPDATE ON firm_access.memberships
         FOR EACH ROW EXECUTE FUNCTION firm_access.guard_membership()`,
      `DROP TRIGGER guard_membership ON firm_access.memberships;
       CREATE TRIGGER guard_membership BEFORE INSERT OR UPDATE OR DELETE ON firm_access.memberships
         FOR EACH ROW EXECUTE FUNCTION firm_access.guard_membership()`],
    ['same-named different acceptance window',
      `ALTER TABLE firm_access.staff_invitations DROP CONSTRAINT staff_acceptance_window,
         ADD CONSTRAINT staff_acceptance_window CHECK (accepted_at IS NULL OR retired_at IS NOT NULL)`,
      `ALTER TABLE firm_access.staff_invitations DROP CONSTRAINT staff_acceptance_window,
         ADD CONSTRAINT staff_acceptance_window CHECK (accepted_at IS NULL OR
           (retired_at IS NOT NULL AND retired_at=accepted_at AND accepted_at>=issued_at AND accepted_at<expires_at))`],
    ['same-named different invitation reference',
      `ALTER TABLE firm_access.memberships DROP CONSTRAINT staff_origin,
         ADD CONSTRAINT staff_origin FOREIGN KEY (staff_invitation_id) REFERENCES firm_access.staff_invitations(id)`,
      `ALTER TABLE firm_access.memberships DROP CONSTRAINT staff_origin,
         ADD CONSTRAINT staff_origin FOREIGN KEY (organization_id,staff_invitation_id)
           REFERENCES firm_access.staff_invitations(organization_id,id)`],
  ]);
  await t.test('members / existing membership and activation history unchanged', async () =>
    assert.ok(isDeepStrictEqual(await history(), original)));
}

export { checkMemberSchema };
