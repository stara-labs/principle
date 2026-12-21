import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { TestContext } from 'node:test';
import type { Pool } from 'pg';
import { command, type ServerFixture } from '../../fixtures/access/lifecycle.ts';

async function checkRoleGrants(t: TestContext, fixture: ServerFixture, issuer: Pool, observer: Pool) {
  const { logins } = fixture;
  for (const [role, pool] of Object.entries({ ...logins, issuer, observer })) {
    await t.test(role + ' / no direct membership updates', () =>
      assert.rejects(pool.query('UPDATE firm_access.memberships SET active=false WHERE false'), { code: '42501' }));
    await t.test(role + ' / no restricted lifecycle records', () =>
      assert.rejects(pool.query('SELECT FROM protected_audit.membership_effects'), { code: '42501' }));
    await t.test(role + ' / internal proof check remains private', () =>
      assert.rejects(pool.query('SELECT firm_access.fresh_membership_proof(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)'),
        { code: '42501' }));
    if (pool !== logins.manager) await t.test(role + ' / no lifecycle command', () =>
      assert.rejects(pool.query('SELECT FROM firm_access.change_membership(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)'),
        { code: '42501' }));
    if (pool !== logins.noticeObserver) await t.test(role + ' / no notice observation', () =>
      assert.rejects(pool.query('SELECT protected_audit.observe_membership_notice(NULL,NULL)'), { code: '42501' }));
  }
}

async function permissions(t: TestContext, fixture: ServerFixture, issuer: Pool, observer: Pool) {
  const { team, staff, post, find, change, db } = fixture;
  await checkRoleGrants(t, fixture, issuer, observer);

  const { admin, backup } = await team();
  const other = await team();
  const member = await staff(admin, 'Riley');
  const target = await find(admin, member);
  const request = command(target, 'suspend');
  await t.test('directory / only current and control fields', () =>
    assert.ok(isDeepStrictEqual(Object.keys(target).sort(), ['email','id','name','role','status','version'])));
  await t.test('directory / no anonymous access', async () => assert.equal((await post('admin/members')).status, 403));
  await t.test('directory / no ordinary member access', async () => assert.equal((await post('admin/members', member)).status, 403));
  await t.test('directory / expected actor must match session', async () =>
    assert.equal((await post('admin/members', { ...admin, member: backup.member })).status, 403));
  await t.test('change / foreign origin denied', async () =>
    assert.equal((await post('admin/members/change', admin, request, 'https://other.example.test')).status, 403));
  await t.test('change / role confirmation required', async () =>
    assert.equal((await change(admin, { ...request, role: undefined })).status, 400));
  for (const [reason, actor, body] of [
    ['ordinary member', member, request],
    ['different firm', other.admin, request],
    ['unknown target', admin, { ...request, target: randomUUID() }],
    ['self suspension', admin, command(await find(admin, admin), 'suspend', await fixture.sign(admin))],
    ['self removal', admin, command(await find(admin, admin), 'remove', await fixture.sign(admin))],
  ] as const) {
    const denied = await change(actor, body);
    await t.test('change / ' + reason + ' conflict', () => assert.equal(denied.status, 409));
    await t.test('change / ' + reason + ' neutral denial', async () => assert.ok((await denied.text()).length === 0));
  }
  await t.test('denials / no change', async () => assert.equal((await find(admin, member)).status, 'active'));
  await t.test('denials / only actor home recorded on foreign request', async () =>
    assert.equal((await db.query(`SELECT FROM protected_audit.events e JOIN protected_audit.membership_effects x USING(receipt_id)
      WHERE e.actor_id=$1 AND e.organization_id=$2 AND e.outcome='denied' AND x.target_id IS NULL`,
    [other.admin.member, other.firm])).rowCount, 1));
}

export { permissions };
