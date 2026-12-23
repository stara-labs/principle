import { resolveFeatures } from '../../../../apps/api/src/features.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activationAccess, signIn } from '../../../../apps/api/src/database/activation.repository.ts';
import { returnedRows } from '../../fixtures/repository.ts';

const firm = '11111111-1111-4111-8111-111111111111';
const { memberEntry } = resolveFeatures({ organization: true, memberEntry: [firm] });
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

const proof = {
  organizationId: firm, invitationId: invitation, approvalId: approval,
  issuer: 'issuer', tenant: row.tenant, subject: 'member', email: row.work_email,
  authenticatedAt: 1, exp: 2,
} as const;

for (const [reason, rows] of [
  ['missing', []], ['ambiguous', [{ membership: firm }, { membership: invitation }]], ['invalid', [{ membership: true }]],
] as const) {
  test('activation rejects ' + reason + ' membership', async t => {
    const access = activationAccess(returnedRows(t, rows));
    const accepted = await access.activate(proof, Buffer.alloc(32));
    assert.equal(accepted, null);
  });
}

test('activation always sends the signed authentication time before expiry', async t => {
  const verifier = returnedRows(t, []);
  const query = t.mock.method(verifier, 'query');
  await activationAccess(verifier).activate(proof, Buffer.alloc(32));
  const args: unknown = query.mock.calls[0]?.arguments[1];
  assert.ok(Array.isArray(args), 'activation requires bound arguments');
  assert.deepEqual(args.slice(7, 9), [proof.authenticatedAt, proof.exp]);
});

test('a denied activation is never replayed', async t => {
  const verifier = returnedRows(t, [{ membership: null }]);
  const query = t.mock.method(verifier, 'query');
  await activationAccess(verifier).activate(proof, Buffer.alloc(32));
  assert.equal(query.mock.callCount(), 1);
});

test('a denied member sign-in never retries the administrator-only signature', async t => {
  const verifier = returnedRows(t, [{ member: null }]);
  const query = t.mock.method(verifier, 'query');
  await signIn(verifier, proof, Buffer.alloc(32), memberEntry);
  assert.equal(query.mock.callCount(), 1);
});

const staff = { organization_id: firm, invitation_id: invitation, project: row.project,
  tenant: row.tenant, work_email: 'staff@example.test', label: 'North Example' };

test('staff verification returns the authorized label for the exact recipient', async t => {
  const access = activationAccess(returnedRows(t, [staff]), memberEntry);
  assert.equal((await access.staffContext(firm, invitation, 'member'))?.label, staff.label);
});

test('staff verification withholds context without a usable subject', async t => {
  const access = activationAccess(returnedRows(t, [staff]), memberEntry);
  assert.equal(await access.staffContext(firm, invitation, '   ') === null, true);
});

for (const [reason, rows] of [
  ['missing', []], ['ambiguous', [staff, staff]],
  ['another firm', [{ ...staff, organization_id: approval }]],
  ['another offer', [{ ...staff, invitation_id: approval }]],
  ['missing project', [{ ...staff, project: '' }]],
  ['missing tenant', [{ ...staff, tenant: null }]],
  ['missing recipient', [{ ...staff, work_email: '' }]],
  ['blank firm name', [{ ...staff, label: '   ' }]],
] as const) {
  test('staff verification withholds context for ' + reason, async t =>
    assert.equal(await activationAccess(returnedRows(t, rows), memberEntry).staffContext(firm, invitation, 'member') === null, true));
}

for (const [reason, rows] of [
  ['missing', []], ['ambiguous', [{ membership: firm }, { membership: invitation }]],
  ['invalid', [{ membership: true }]], ['denied', [{ membership: null }]],
] as const) {
  test('staff acceptance withholds the grant on ' + reason + ' membership', async t => {
    const access = activationAccess(returnedRows(t, rows), memberEntry);
    const accepted = await access.acceptStaff({ organizationId: firm, invitationId: invitation,
      issuer: 'https://securetoken.google.com/' + staff.project, tenant: staff.tenant,
      subject: 'member', email: staff.work_email, authenticatedAt: 1, exp: 2 }, Buffer.alloc(32), 'Example Member');
    assert.equal(accepted, null);
  });
}
