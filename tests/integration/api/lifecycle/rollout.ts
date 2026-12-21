import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { TestContext } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { command, type ServerFixture, type Session } from '../../fixtures/access/lifecycle.ts';

async function capabilities(fixture: ServerFixture, actor: Session) {
  const response = await fixture.post('organization/entry', actor);
  assert.equal(response.status, 200, 'membership rollout / administrator still has organization access');
  const scope = await response.json().catch(() => null);
  assert.ok(scope?.firm === actor.firm && scope.member === actor.member, 'membership rollout / verified actor');
  return scope.capabilities;
}

async function denied(t: TestContext, fixture: ServerFixture, admin: Session, last: object, next: object) {
  for (const [name, request, status] of [
    ['directory', undefined, 403], ['replay', last, 409], ['new operation', next, 409],
  ] as const) {
    const response = await (request ? fixture.change(admin, request) : fixture.post('admin/members', admin));
    await t.test('membership rollout / excluded ' + name + ' refused', () => assert.equal(response.status, status));
    await t.test('membership rollout / no data in excluded ' + name, async () => assert.ok(!(await response.text())));
  }
  // Only the locked actor is attributable. An excluded request never
  // authorizes looking up a target, even for a previously accepted command.
  const evidence = await fixture.db.query(`
    SELECT e.action FROM protected_audit.events e JOIN protected_audit.membership_effects x USING(receipt_id)
    WHERE e.actor_id=$1 AND e.organization_id=$2 AND e.source='firm_access.membership'
      AND e.outcome='denied' AND x.reason='authority' AND x.target_id IS NULL AND x.target_email IS NULL
    ORDER BY e.action`, [admin.member, admin.firm]);
  await t.test('membership rollout / scoped refusal receipts before target lookup', () =>
    assert.deepEqual(evidence.rows.map(row => row.action), ['membership.directory', 'membership.reactivate', 'membership.suspend']));
}

async function administratorOnly(t: TestContext, fixture: ServerFixture, backup: Session, member: Session) {
  const { post, restart, sign } = fixture;
  // Withdraw both features. The 006 entry signature must still admit a
  // current administrator who originally joined through a staff offer.
  await restart({ organization: true });
  const result = await capabilities(fixture, backup);
  await t.test('administrator only / no optional controls', () =>
    assert.ok(isDeepStrictEqual(result, { inviteMembers: false, viewOwnProfile: false, manageMembers: false })));
  await t.test('administrator only / active ordinary member cannot enter', async () =>
    assert.equal((await post('organization/entry', member)).status, 403));
  // A whole-second proof must postdate the staff member's existing session.
  await delay(1100);
  await t.test('administrator only / fresh ordinary member sign-in refused', async () =>
    assert.equal((await post('initial/sign-in', undefined, { token: await sign(member) })).status, 403));
}

async function rollout(t: TestContext, fixture: ServerFixture) {
  const { team, staff, find, change, post, restart } = fixture;
  const included = await team();
  const excluded = await team('Aspen Example');
  const retained = await staff(included.admin, 'Morgan');
  const withdrawn = await staff(excluded.admin, 'Robin');
  const previous = command(await find(excluded.admin, withdrawn), 'suspend');
  assert.equal((await change(excluded.admin, previous)).status, 200, 'membership rollout / original change committed');
  const target = await find(excluded.admin, withdrawn);
  assert.equal(target.status, 'suspended', 'membership rollout / current version for review');
  const next = command(target, 'reactivate');
  try {
    await administratorOnly(t, fixture, included.backup, retained);
    // Withdrawing invitations and new staff entry must not prevent offboarding.
    await restart({ organization: true, membershipManagement: [included.firm] });
    for (const [label, actor, manageMembers] of [
      ['included', included.admin, true], ['excluded', excluded.admin, false],
    ] as const) {
      const result = await capabilities(fixture, actor);
      await t.test('membership rollout / ' + label + ' receives only action booleans', () =>
        assert.ok(isDeepStrictEqual(result, { inviteMembers: false, viewOwnProfile: false, manageMembers })));
    }
    await denied(t, fixture, excluded.admin, previous, next);
    const suspend = command(await find(included.admin, retained), 'suspend');
    assert.equal((await change(included.admin, suspend)).status, 200, 'membership rollout / offboarding without staff entry');
    await t.test('membership rollout / included change revokes existing session', async () =>
      assert.equal((await post('organization/entry', retained)).status, 410));
    await restart({ organization: true, memberEntry: 'all', staffInvitations: 'all' });
    for (const path of ['admin/members', 'admin/members/change']) {
      await t.test('membership disabled / no route despite adapters / ' + path, async () =>
        assert.equal((await post(path, excluded.admin, next)).status, 404));
    }
  } finally {
    await restart();
  }
  await t.test('membership rollout / excluded operation preserves standing and version', async () =>
    assert.ok(isDeepStrictEqual(await find(excluded.admin, withdrawn), target)));
}

export { rollout };
