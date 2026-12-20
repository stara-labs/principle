import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activationAccess } from '../../../../apps/api/src/database/activation.repository.ts';
import { returnedRows } from '../../fixtures/repository.ts';

const firm = '11111111-1111-4111-8111-111111111111';
const invitation = '22222222-2222-4222-8222-222222222222';
const approval = '33333333-3333-4333-8333-333333333333';
const row = { organization_id: firm, invitation_id: invitation, approval_id: approval,
  project: 'example-project', tenant: 'north', work_email: 'admin@example.test' };

for (const [reason, rows] of [
  ['missing', []], ['ambiguous', [row, row]],
  ['foreign firm', [{ ...row, organization_id: approval }]],
  ['another invitation', [{ ...row, invitation_id: approval }]],
  ['no approval', [{ ...row, approval_id: null }]],
  ['no project', [{ ...row, project: '' }]],
  ['no tenant', [{ ...row, tenant: null }]],
  ['no address', [{ ...row, work_email: null }]],
] as const) {
  test('activation context denies ' + reason, async t =>
    assert.equal(await activationAccess(returnedRows(t, rows)).context(firm, invitation), null));
}

for (const [reason, rows] of [
  ['empty', [{ label: '  ' }]], ['wrong type', [{ label: 1 }]], ['duplicate', [{ label: 'A' }, { label: 'B' }]],
] as const) {
  test('verification withholds ' + reason + ' label', async t =>
    assert.equal(await activationAccess(returnedRows(t, rows)).label(firm, invitation), undefined));
}

for (const [reason, rows] of [
  ['missing', []], ['ambiguous', [{ membership: firm }, { membership: invitation }]], ['invalid', [{ membership: true }]],
] as const) {
  test('activation rejects ' + reason + ' membership', async t => {
    const access = activationAccess(returnedRows(t, rows));
    const accepted = await access.activate({ organizationId: firm, invitationId: invitation, approvalId: approval,
      issuer: 'issuer', tenant: row.tenant, subject: 'member', email: row.work_email, exp: 1 }, Buffer.alloc(32));
    assert.equal(accepted, null);
  });
}
