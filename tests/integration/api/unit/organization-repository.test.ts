import assert from 'node:assert/strict';
import { test } from 'node:test';
import { signIn } from '../../../../apps/api/src/database/activation.repository.ts';
import { organizationAccess } from '../../../../apps/api/src/database/organization.repository.ts';
import { returnedRows } from '../../fixtures/repository.ts';

const firm = '11111111-1111-4111-8111-111111111111';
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
