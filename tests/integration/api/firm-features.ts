import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import type { Pool } from 'pg';
import { change, withFeatures, type Feature, type Logins, type Roles, type Scenario, type Setup }
  from '../fixtures/access/firm-features.ts';
import { command, type Session } from '../fixtures/access/lifecycle.ts';
import { walkCustomerSettings } from './customer-settings.ts';
import { featurePage } from './feature-page.ts';

async function roleBoundaries(t: TestContext, setup: Setup, logins: Logins, roles: Roles) {
  for (const [name, db] of Object.entries({ ...logins, issuer: roles.issuer, observer: setup.observer })) {
    await t.test('firm features / ' + name + ' cannot list operator assignments', () =>
      assert.rejects(db.query('SELECT FROM firm_access.panel_features(NULL)'), { code: '42501' }));
    await t.test('firm features / ' + name + ' cannot change settings', () =>
      assert.rejects(db.query('SELECT firm_access.panel_set_feature(NULL,NULL,NULL,NULL,NULL,NULL)'), { code: '42501' }));
  }
  for (const table of ['firm_access.feature_releases', 'firm_access.firm_features', 'firm_access.feature_operators',
    'protected_audit.feature_events']) {
    await t.test('firm features / operator has no table access to ' + table, () =>
      assert.rejects(setup.operator.query('SELECT FROM ' + table), { code: '42501' }));
    await t.test('firm features / operator cannot remove rows from ' + table, () =>
      assert.rejects(setup.operator.query('DELETE FROM ' + table + ' WHERE false'), { code: '42501' }));
  }
}

async function operatorAccess(t: TestContext, { operator, north, south, unassigned }: Scenario) {
  const { panel, read, write, list, headers } = operator;
  const request = change(north.firm, 'staffInvitations', true);
  for (const [label, identity] of [
    ['customer administrator', { cookie: north.cookie }],
    ['other principal', { ...headers, 'x-goog-iap-jwt-assertion': panel.deniedIdentities[0] }],
    ['no MFA', { ...headers, cookie: '__Host-operator=' + panel.withoutMfa }],
  ] as const) {
    await t.test('firm features / ' + label + ' cannot read', async () =>
      assert.equal((await read(identity)).status, 403));
    await t.test('firm features / ' + label + ' cannot change settings', async () =>
      assert.equal((await write(request, identity)).status, 403));
  }
  for (const [label, body] of [
    ['no reason', { reason: undefined }], ['unknown reason', { reason: 'other' }],
    ['missing confirmation', { confirm: undefined }], ['opposite confirmation', { confirm: 'disable' }],
    ['unknown feature', { feature: 'other' }], ['attempted release change', { released: true }],
  ] as const) {
    await t.test('firm features / reject ' + label, async () =>
      assert.equal((await write({ ...request, ...body })).status, 403));
  }
  await t.test('firm features / reject foreign origin', async () =>
    assert.equal((await write(request, headers, 'https://other.example.test')).status, 403));
  const rows = await list();
  await t.test('firm features / only assigned firms', () =>
    assert.ok(isDeepStrictEqual(new Set(rows.map(row => row.firm)), new Set([north.firm, south.firm]))));
  await t.test('firm features / unassigned firm refused', async () =>
    assert.equal((await write({ ...request, firm: unassigned })).status, 409));
  await t.test('firm features / unreleased feature refused', async () =>
    assert.equal((await write(change(north.firm, 'membershipManagement', true))).status, 409));
  await t.test('firm features / no settings after refusals', async () =>
    assert.ok((await list()).every(row => !row.enabled && row.version === null)));
}

async function capabilities({ customer }: Scenario, actor: Session) {
  const entry = await customer.post('organization/entry', actor);
  assert.equal(entry.status, 200, 'firm features / existing administrator still has access');
  const result = await entry.json().catch(() => null);
  assert.ok(result?.firm === actor.firm && result.member === actor.member, 'firm features / verified actor');
  return result.capabilities;
}

async function version({ operator, north }: Scenario, feature: Feature) {
  const row = (await operator.list()).find(item => item.firm === north.firm && item.feature === feature);
  assert.ok(row?.enabled && row.version, 'firm features / current enabled version of ' + feature);
  return row.version;
}

async function invitationAccess(t: TestContext, s: Scenario) {
  const { customer, operator, north, south } = s;
  const request = change(north.firm, 'staffInvitations', true);
  await t.test('firm features / default off', async () =>
    assert.equal((await operator.invitations(customer.origin, north)).status, 403));
  // Race first writes against an absent row. Only the committed version
  // can authorize a later change, including a reversal by the same operator.
  const responses = await Promise.all([operator.write(request), operator.write(request)]);
  assert.deepEqual(responses.map(reply => reply.status).sort(), [200, 409], 'firm features / one initial writer');
  const current = await version(s, 'staffInvitations');
  await t.test('firm features / existing session sees only the approved capability', async () =>
    assert.ok(isDeepStrictEqual(await capabilities(s, north),
      { inviteMembers: true, manageMembers: false, viewOwnProfile: false })));
  await t.test('firm features / other firm remains off', async () =>
    assert.equal((await capabilities(s, south)).inviteMembers, false));
  await t.test('firm features / separate firm cannot read invitations', async () =>
    assert.equal((await operator.invitations(customer.origin, south)).status, 403));
  await customer.db.query("UPDATE firm_access.feature_releases SET released=false WHERE feature='staffInvitations'");
  try {
    await t.test('firm features / owner withdrawal overrides enabled setting', async () =>
      assert.equal((await operator.invitations(customer.origin, north)).status, 403));
    await t.test('firm features / owner withdrawal removes invitation capability', async () =>
      assert.equal((await capabilities(s, north)).inviteMembers, false));
  } finally {
    await customer.db.query("UPDATE firm_access.feature_releases SET released=true WHERE feature='staffInvitations'");
  }
  const first = customer.includesJoinLink.length;
  const invitation = await customer.issue(north, 'pending@example.test');
  await t.test('firm features / no join link while entry is off', () =>
    assert.deepEqual(customer.includesJoinLink.slice(first), [false]));
  const off = change(north.firm, 'staffInvitations', false, current);
  assert.equal((await operator.write(off)).status, 200, 'firm features / committed withdrawal');
  await t.test('firm features / stale replay fails', async () =>
    assert.equal((await operator.write(request)).status, 409));
  await t.test('firm features / stale list denied', async () =>
    assert.equal((await operator.invitations(customer.origin, north)).status, 403));
  await t.test('firm features / stale resend denied', async () =>
    assert.equal((await customer.post('admin/invitations', north, {
      operation: 'resend', firm: north.firm, requestId: randomUUID(), reference: invitation,
    })).status, 409));
}

async function auditedChanges(t: TestContext, { customer, north, actor }: Scenario) {
  const { db } = customer;
  const events = await db.query(`SELECT previous_enabled, enabled FROM protected_audit.feature_events
    WHERE organization_id=$1 AND feature='staffInvitations' AND actor_id=$2
      AND reason='approved_rollout' AND occurred_at IS NOT NULL AND outcome='changed' ORDER BY occurred_at`,
  [north.firm, actor]);
  await t.test('firm features / attributed invitation transitions', () =>
    assert.deepEqual(events.rows, [{ previous_enabled: false, enabled: true }, { previous_enabled: true, enabled: false }]));
  const refused = await db.query(`SELECT FROM protected_audit.feature_events
    WHERE organization_id=$1 AND actor_id=$2 AND feature='membershipManagement' AND outcome='denied'`,
  [north.firm, actor]);
  await t.test('firm features / unreleased denial attributed', () => assert.equal(refused.rowCount, 1));
}

async function memberAccess(t: TestContext, s: Scenario) {
  const { customer, operator, north, member } = s;
  const { post, db } = customer;
  const entry = change(north.firm, 'memberEntry', true);
  await db.query('ALTER TABLE protected_audit.feature_events RENAME TO withheld_events');
  try {
    await t.test('firm features / no confirmation without protected receipt', async () =>
      assert.equal((await operator.write(entry)).ok, false));
  } finally {
    await db.query('ALTER TABLE protected_audit.withheld_events RENAME TO feature_events');
  }
  await t.test('firm features / failed receipt rolls back feature state', async () =>
    assert.equal((await post('organization/entry', member)).status, 403));
  assert.equal((await operator.write(entry)).status, 200, 'firm features / enable member entry after rollback');
  await t.test('firm features / member can enter', async () =>
    assert.equal((await post('organization/profile', member)).status, 200));
  const off = change(north.firm, 'memberEntry', false, await version(s, 'memberEntry'));
  assert.equal((await operator.write(off)).status, 200, 'firm features / withdraw member entry');
  for (const action of ['entry', 'profile']) {
    await t.test('firm features / old member session denied ' + action, async () =>
      assert.equal((await post('organization/' + action, member)).status, 403));
  }
}

async function staffAccess(t: TestContext, s: Scenario) {
  const { operator, customer, north, member } = s;
  await customer.db.query("UPDATE firm_access.feature_releases SET released=true WHERE feature='membershipManagement'");
  const enable = change(north.firm, 'membershipManagement', true);
  assert.equal((await operator.write(enable)).status, 200, 'firm features / enable management');
  const target = await customer.find(north, member);
  await t.test('firm features / released management grants no new role', async () =>
    assert.equal((await customer.post('admin/members', member)).status, 403));
  const stale = command(target, 'suspend');
  const off = change(north.firm, 'membershipManagement', false, await version(s, 'membershipManagement'));
  assert.equal((await operator.write(off)).status, 200, 'firm features / disable management');
  await t.test('firm features / directory closed', async () =>
    assert.equal((await customer.post('admin/members', north)).status, 403));
  await t.test('firm features / stale membership command cannot suspend', async () =>
    assert.equal((await customer.change(north, stale)).status, 409));
  await t.test('firm features / membership unchanged', async () =>
    assert.equal((await customer.db.query('SELECT active FROM firm_access.memberships WHERE id=$1',
      [target.id])).rows[0]?.active, true));
}

async function checkFirmFeatures(t: TestContext, db: Pool, roles: Roles, logins: Logins, setup: Setup) {
  await withFeatures(db, roles, logins, setup, async scenario => {
    await roleBoundaries(t, setup, logins, roles);
    await operatorAccess(t, scenario);
    await invitationAccess(t, scenario);
    await auditedChanges(t, scenario);
    await memberAccess(t, scenario);
    if (process.env.INVITE_BROWSER) await featurePage(t, scenario, process.env.INVITE_BROWSER);
    await staffAccess(t, scenario);
    if (process.env.INVITE_BROWSER) {
      await walkCustomerSettings(t, scenario, roles.sender, process.env.INVITE_BROWSER);
    }
    await db.query('UPDATE firm_access.operator_sessions SET revoked_at=now() WHERE digest=$1', [scenario.operator.panel.digest]);
    await t.test('firm features / revoked operator read denied', async () =>
      assert.equal((await scenario.operator.read()).status, 403));
  });
}

export { checkFirmFeatures };
