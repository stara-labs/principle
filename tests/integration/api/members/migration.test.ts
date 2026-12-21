import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import type { Pool } from 'pg';
import { migrate } from '../../../../deploy/database/src/migration-runner.ts';
import type { Firm } from '../../fixtures/members/administrator.ts';

async function installedVersion(db: Pool) {
  return (await db.query('SELECT count(*)::int AS version FROM public.migration_history')).rows[0].version;
}

async function checkUpgrade(t: TestContext, db: Pool, runner: Pool, firm: Firm) {
  const history = async () => (await db.query(`
    SELECT m.id,m.invitation_id,m.identity_id,m.role,m.active,e.receipt_id,e.occurred_at,e.outcome
    FROM firm_access.memberships m JOIN protected_audit.events e
      ON e.organization_id=m.organization_id AND e.actor_id=m.id AND e.invitation_id=m.invitation_id
    WHERE m.id=$1 AND e.outcome='activated'`, [firm.admin])).rows;
  const original = await history();
  assert.equal(original.length, 1, '008 / existing administrator activation receipt');
  assert.equal(await installedVersion(db), 8, '008 / upgrade starts from onboarding profile');

  // Force a postcondition failure after 009 has executed, then inspect the
  // restored pre-upgrade constraints, receipt and ledger before retrying.
  await db.query('GRANT SELECT ON firm_access.sessions TO principle_staff_sender');
  try {
    await assert.rejects(migrate(runner, 'members'), /Unexpected migration state/,
      '009 / unexpected table privilege must block upgrade before rollback checks');
  } finally {
    await db.query('REVOKE SELECT ON firm_access.sessions FROM principle_staff_sender');
  }
  assert.equal(await installedVersion(db), 8, '009 / failed upgrade leaves 008 ledger before retry');
  await t.test('009 / failed upgrade preserves original uniqueness', async () =>
    assert.equal((await db.query("SELECT to_regclass('firm_access.memberships_organization_id_key') IS NOT NULL AS kept")).rows[0].kept, true));
  await t.test('009 / failed upgrade retains administrator', async () => assert.equal(isDeepStrictEqual(await history(), original), true));

  await checkRevocationRollback(t, db, runner);
  await migrate(runner, 'members');
  await migrate(runner, 'members');
  await migrate(runner, 'onboarding');
  await migrate(runner);
  await t.test('009 / older profiles and reruns preserve installed version', async () => assert.equal(await installedVersion(db), 9));
  await t.test('009 / existing membership and activation history unchanged', async () => assert.equal(isDeepStrictEqual(await history(), original), true));
  await checkFollowOnDrift(t, db, runner);
}

async function checkRevocationRollback(t: TestContext, db: Pool, runner: Pool) {
  await db.query('ALTER TABLE firm_access.memberships DISABLE TRIGGER invalidate_member');
  try {
    await assert.rejects(migrate(runner, 'members'), /Unexpected migration state/,
      '009 / missing revocation must block upgrade before retry');
  } finally {
    await db.query('ALTER TABLE firm_access.memberships ENABLE TRIGGER invalidate_member');
  }
  assert.equal(await installedVersion(db), 8, '009 / revocation drift rolls back the upgrade');
  await t.test('009 / revocation drift rolls back staff acceptance column', async () =>
    assert.equal((await db.query(`SELECT FROM pg_attribute WHERE attrelid='firm_access.staff_invitations'::regclass
      AND attname='accepted_at' AND NOT attisdropped`)).rowCount, 0));
}

async function checkFollowOnDrift(t: TestContext, db: Pool, runner: Pool) {
  // Exercise one deviation at a time, on this disposable database only.
  // Restore the original definition before the next migration check.
  const cases = [
    ['unexpected grant on scoped invitation read',
      'GRANT EXECUTE ON FUNCTION firm_access.pending_staff(bytea,text,text,uuid[]) TO invite_migrator',
      'REVOKE EXECUTE ON FUNCTION firm_access.pending_staff(bytea,text,text,uuid[]) FROM invite_migrator'],
    ['unexpected grant on dispatch lookup',
      'GRANT EXECUTE ON FUNCTION firm_access.staff_delivery(uuid,uuid) TO invite_migrator',
      'REVOKE EXECUTE ON FUNCTION firm_access.staff_delivery(uuid,uuid) FROM invite_migrator'],
    ['unexpected grant on member rotation',
      'GRANT EXECUTE ON FUNCTION firm_access.rotate_session(text,text,text,text,bigint,bigint,bytea,text[]) TO invite_migrator',
      'REVOKE EXECUTE ON FUNCTION firm_access.rotate_session(text,text,text,text,bigint,bigint,bytea,text[]) FROM invite_migrator'],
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
         ADD CONSTRAINT staff_acceptance_window CHECK (accepted_at IS NULL)`,
      `ALTER TABLE firm_access.staff_invitations DROP CONSTRAINT staff_acceptance_window,
         ADD CONSTRAINT staff_acceptance_window CHECK (accepted_at IS NULL OR
           (retired_at IS NOT NULL AND retired_at=accepted_at AND accepted_at>=issued_at AND accepted_at<expires_at))`],
    ['same-named different invitation reference',
      `ALTER TABLE firm_access.memberships DROP CONSTRAINT staff_origin,
         ADD CONSTRAINT staff_origin FOREIGN KEY (staff_invitation_id) REFERENCES firm_access.staff_invitations(id)`,
      `ALTER TABLE firm_access.memberships DROP CONSTRAINT staff_origin,
         ADD CONSTRAINT staff_origin FOREIGN KEY (organization_id,staff_invitation_id)
           REFERENCES firm_access.staff_invitations(organization_id,id)`],
  ];
  for (const [name, change, restore] of cases) {
    await db.query(change);
    try {
      await t.test('009 / block follow-on release for ' + name, () =>
        assert.rejects(migrate(runner), /Unexpected migration state/));
    } finally {
      await db.query(restore);
    }
    await migrate(runner);
  }
}

export { checkUpgrade };
