import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import type { TestContext } from 'node:test';
import type { Pool } from 'pg';
import { migrate } from '../../../../deploy/database/src/migration-runner.ts';
import { driftCases } from '../../fixtures/access/lifecycle-drift.ts';

async function upgrade(t: TestContext, db: Pool, runner: Pool) {
  const version = async () => (await db.query('SELECT count(*)::int AS n FROM public.migration_history')).rows[0].n;
  assert.equal(await version(), 9, '010 / starts on confirmed member schema');
  const history = async () => (await db.query('SELECT id,organization_id,active,role,removed_at FROM firm_access.memberships ORDER BY id')).rows;
  const entryContract = async () => (await db.query(`
    SELECT oid,proowner,proacl,prosecdef,proisstrict,proconfig FROM pg_proc
    WHERE oid='firm_access.organization_entry(bytea)'::regprocedure`)).rows[0];
  const entry = await entryContract();
  assert.ok(entry, '010 / existing administrator entry contract');
  const before = await history();
  assert.ok(before.length, '010 / populated upgrade witness');
  await db.query('GRANT SELECT ON firm_access.memberships TO principle_staff_observer');
  try {
    await assert.rejects(migrate(runner, 'lifecycle'), /Unexpected migration state/,
      '010 / unexpected privilege must block installation before rollback checks');
  } finally {
    await db.query('REVOKE SELECT ON firm_access.memberships FROM principle_staff_observer');
  }
  assert.equal(await version(), 9, '010 / failed installation must preserve ledger before retry');
  assert.equal((await db.query("SELECT to_regclass('firm_access.membership_actions') IS NULL AS clean")).rows[0].clean,
    true, '010 / failed installation must restore schema before retry');
  await migrate(runner, 'lifecycle');
  await migrate(runner, 'lifecycle');
  await migrate(runner, 'members');
  await migrate(runner);
  assert.equal(await version(), 10, '010 / lower profiles preserve upgrade before integrity tests');
  await t.test('010 / retained existing memberships', async () => assert.ok(isDeepStrictEqual(await history(), before)));
  await t.test('010 / administrator entry retains identity, owner, grants and protections', async () =>
    assert.deepEqual(await entryContract(), entry));
  for (const [reason, change, restore] of driftCases) {
    await db.query(change);
    try {
      await t.test('010 / reject ' + reason, () => assert.rejects(migrate(runner), /Unexpected migration state/));
    } finally {
      await db.query(restore);
    }
    await migrate(runner);
  }
}

export { upgrade };
