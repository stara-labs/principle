import { resolveFeatures } from '../../../../apps/api/src/features.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { signIn } from '../../../../apps/api/src/database/activation.repository.ts';
import { organizationAccess } from '../../../../apps/api/src/database/organization.repository.ts';
import { returnedRows } from '../../fixtures/repository.ts';

const firm = '11111111-1111-4111-8111-111111111111';
const { memberEntry } = resolveFeatures({ organization: true, memberEntry: [firm] });
const member = '22222222-2222-4222-8222-222222222222';
const entry = { firm, member, label: 'North', actor_role: 'administrator' };

for (const [reason, rows] of [
  ['missing entry', []], ['ambiguous entry', [entry, entry]],
  ['invalid firm', [{ ...entry, firm: null }]], ['invalid member', [{ ...entry, member: 'unknown' }]],
  ['blank label', [{ ...entry, label: '  ' }]], ['invalid label', [{ ...entry, label: false }]],
  ['non-administrator', [{ ...entry, actor_role: 'member' }]],
] as const) {
  test('organization entry denies ' + reason, async t =>
    assert.equal(await organizationAccess(returnedRows(t, rows)).enter(Buffer.alloc(32)), null));
}

for (const [reason, rows] of [
  ['absent', []], ['ambiguous', [{ ended: true }, { ended: true }]],
  ['non-boolean', [{ ended: 'true' }]], ['negative', [{ ended: false }]],
] as const) {
  test('logout rejects ' + reason + ' confirmation', async t =>
    assert.equal(await organizationAccess(returnedRows(t, rows)).logout(Buffer.alloc(32), member), false));
}

for (const [reason, rows] of [
  ['absent', []], ['ambiguous', [{ member }, { member }]], ['malformed', [{ member: true }]],
] as const) {
  test('return sign-in denies ' + reason + ' membership', async t => {
    const confirmed = await signIn(returnedRows(t, rows), {
      issuer: 'issuer', tenant: 'north', subject: 'subject', email: 'admin@example.test', authenticatedAt: 1, exp: 2,
    }, Buffer.alloc(32));
    assert.equal(confirmed, false);
  });
}

test('opted-in organization accepts an authorized Firm Member', async t => {
  const access = organizationAccess(returnedRows(t, [{ ...entry, actor_role: 'member' }]), memberEntry);
  assert.equal((await access.enter(Buffer.alloc(32)))?.entry.role, 'member');
});

test('opted-in organization rejects an unknown role', async t => {
  const access = organizationAccess(returnedRows(t, [{ ...entry, actor_role: 'unknown' }]), memberEntry);
  assert.equal(await access.enter(Buffer.alloc(32)), null);
});

const managed = { ...entry, invitations: true, profiles: false, management: false };
for (const [reason, rows] of [
  ['missing firm decision', []],
  ['ambiguous decision', [managed, managed]],
  ['non-boolean invitation setting', [{ ...managed, invitations: 'true' }]],
  ['absent management decision', [{ ...managed, management: null }]],
  ['absent profile decision', [{ ...managed, profiles: undefined }]],
  ['member without entry', [{ ...managed, actor_role: 'member' }]],
] as const) {
  test('managed entry denies ' + reason, async t => {
    const access = organizationAccess(returnedRows(t, rows), memberEntry);
    assert.equal(await access.enter(Buffer.alloc(32), true), null);
  });
}

const own = { ...entry, actor_role: 'member', work_email: 'staff@example.test', display_name: 'Example Member' };

test('default organization does not disclose profiles', async t => {
  const access = organizationAccess(returnedRows(t, [{ ...own, actor_role: 'administrator' }]));
  assert.equal(await access.profile(Buffer.alloc(32), member) === null, true);
});

for (const [reason, rows] of [
  ['missing', []], ['ambiguous', [own, own]],
  ['different membership', [{ ...own, member: firm }]],
  ['missing firm', [{ ...own, firm: null }]],
  ['unknown role', [{ ...own, actor_role: 'unknown' }]],
  ['blank firm name', [{ ...own, label: ' ' }]],
  ['missing work email', [{ ...own, work_email: null }]],
  ['blank display name', [{ ...own, display_name: ' ' }]],
] as const) {
  test('own profile denies ' + reason, async t => {
    const access = organizationAccess(returnedRows(t, rows), memberEntry);
    assert.equal(await access.profile(Buffer.alloc(32), member) === null, true);
  });
}

for (const role of ['administrator', 'member']) {
  test(role + ' profile projects only current display name, work email, role and firm name', async t => {
    const access = organizationAccess(returnedRows(t, [{ ...own, actor_role: role, extra: 'restricted' }]), memberEntry);
    const profile = await access.profile(Buffer.alloc(32), member);
    assert.equal(isDeepStrictEqual(profile, {
      displayName: own.display_name, email: own.work_email, role, name: own.label,
    }), true, 'expected only the approved profile fields');
  });
}

for (const { name, scope, signature, firms } of [
  { name: 'administrator', scope: undefined, signature: 'organization_entry($1)' },
  { name: 'selected firms', scope: memberEntry, signature: 'organization_entry_with_members($1, $2)', firms: [firm] },
  {
    name: 'all firms', scope: resolveFeatures({ organization: true, memberEntry: 'all' }).memberEntry,
    signature: 'organization_entry_with_members($1, $2)', firms: ['all'],
  },
]) {
  test('organization entry / ' + name + ' / denied entry binds one matching statement', async t => {
    const home = returnedRows(t, []);
    const query = t.mock.method(home, 'query');
    const digest = Buffer.alloc(32);
    const result = await organizationAccess(home, scope).enter(digest);
    assert.equal(query.mock.callCount(), 1, 'one query required before checking its bindings');
    const [sql, parameters] = query.mock.calls[0].arguments;
    await t.test('procedure signature', () =>
      assert.equal(sql, 'SELECT firm, member, label, actor_role\nFROM firm_access.' + signature + ';'));
    await t.test('parameters in order', () =>
      assert.deepEqual(parameters, firms ? [digest, firms] : [digest]));
    await t.test('missing entry grants no scope', () => assert.equal(result, null));
  });
}
