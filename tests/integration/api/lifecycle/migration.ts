import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import type { TestContext } from 'node:test';
import type { Pool } from 'pg';
import { checkDrift } from '../../fixtures/postgres/drift.ts';
import { driftCases } from '../../fixtures/access/lifecycle-drift.ts';

async function checkLifecycleSchema(t: TestContext, db: Pool, runner: Pool) {
  const history = async () => (await db.query('SELECT id,organization_id,active,role,removed_at FROM firm_access.memberships ORDER BY id')).rows;
  const entryContract = async () => (await db.query(`
    SELECT oid,proowner,proacl,prosecdef,proisstrict,proconfig FROM pg_proc
    WHERE oid='firm_access.organization_entry(bytea)'::regprocedure`)).rows[0];
  const entry = await entryContract();
  assert.ok(entry, 'lifecycle / existing administrator entry contract');
  const before = await history();
  assert.ok(before.length, 'lifecycle / populated membership witness');
  await checkDrift(t, db, runner, 'lifecycle', [
    ['observer reading membership rows',
      'GRANT SELECT ON firm_access.memberships TO principle_staff_observer',
      'REVOKE SELECT ON firm_access.memberships FROM principle_staff_observer'],
    ...driftCases,
  ]);
  await t.test('lifecycle / retained existing memberships', async () => assert.ok(isDeepStrictEqual(await history(), before)));
  await t.test('lifecycle / administrator entry retains identity, owner, grants and protections', async () =>
    assert.deepEqual(await entryContract(), entry));
}

export { checkLifecycleSchema };
