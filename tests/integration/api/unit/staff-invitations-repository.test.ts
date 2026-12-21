import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { test } from 'node:test';
import { staffIssuer, staffObserver } from '../../../../apps/api/src/database/staff-invitations.repository.ts';
import { issueStaffInvitation } from '../../../../apps/api/src/staff-issue.ts';
import { returnedRows } from '../../fixtures/repository.ts';

const firm = '11111111-1111-4111-8111-111111111111';
const reference = '22222222-2222-4222-8222-222222222222';
const request = '33333333-3333-4333-8333-333333333333';
const correlation = '44444444-4444-4444-8444-444444444444';
const dispatch = '55555555-5555-4555-8555-555555555555';
const email = 'staff@example.test';
const empty = { firm, reference: null, email: null, expires_at: null, delivery: null };
const offer = { firm, reference, email, expires_at: new Date(1000), delivery: 'unknown', recovery: request };
const action = { ...offer, address: email, dispatch, correlation };

test('authorized empty list retains the verified firm', async t => {
  const list = await staffIssuer(returnedRows(t, [empty])).list(Buffer.alloc(32), 'all');
  assert.equal(isDeepStrictEqual(list, { firm, offers: [] }), true, 'expected an authorized empty list');
});

test('the list omits the private recovery and sender fields', async t => {
  const list = await staffIssuer(returnedRows(t, [action])).list(Buffer.alloc(32), 'all');
  const expected = { firm, offers: [{ reference, email, expiresAt: offer.expires_at, delivery: 'unknown' }] };
  assert.equal(isDeepStrictEqual(list, expected), true, 'expected only the public invitation fields');
});

for (const [reason, rows] of [
  ['no authority', []], ['invalid firm', [{ ...offer, firm: false }]], ['mixed firms', [offer, { ...offer, firm: request, reference: firm }]],
  ['duplicate reference', [offer, offer]], ['missing address', [{ ...offer, email: null }]],
  ['incomplete empty row', [{ ...empty, email }]], ['empty row alongside offers', [empty, offer]],
  ['invalid expiry', [{ ...offer, expires_at: new Date(NaN) }]], ['invalid delivery', [{ ...offer, delivery: 1 }]],
] as const) {
  test('pending list denies ' + reason, async t =>
    assert.equal(await staffIssuer(returnedRows(t, rows)).list(Buffer.alloc(32), 'all') === null, true));
}

for (const [reason, rows] of [
  ['denial', []], ['ambiguous offer', [offer, offer]], ['foreign firm', [{ ...offer, firm: request }]],
  ['other offer', [{ ...offer, reference: request }]], ['missing recovery key', [{ ...offer, recovery: null }]],
  ['unknown status vocabulary', [{ ...offer, delivery: 'pending' }]],
] as const) {
  test('status check withholds recovery on ' + reason, async t =>
    assert.equal(await staffIssuer(returnedRows(t, rows)).check(Buffer.alloc(32), firm, reference) === null, true));
}

for (const [reason, rows] of [
  ['no receipt', []], ['duplicate receipt', [action, action]], ['wrong recipient', [{ ...action, address: 'other@example.test' }]],
  ['missing correlation', [{ ...action, correlation: null }]], ['invalid attempt', [{ ...action, dispatch: 'bad' }]],
  ['prior delivery', [{ ...action, delivery: 'sent' }]], ['invalid expiry', [{ ...action, expires_at: 'later' }]],
  ['replay', [{ ...action, dispatch: null, address: null, correlation: null }]],
] as const) {
  test('issuer does not send on ' + reason, async t => {
    const send = t.mock.fn(async () => 'sent' as const);
    await issueStaffInvitation(returnedRows(t, rows), returnedRows(t, []), send, 'a'.repeat(43), firm, request, email);
    assert.equal(send.mock.callCount(), 0);
  });
}

test('a resend cannot move to another offer', async t =>
  assert.equal(await staffIssuer(returnedRows(t, [action])).prepareSend(Buffer.alloc(32), firm, request,
    { operation: 'resend', target: request, email: null }) === null, true));

test('a correction requires a new offer', async t =>
  assert.equal(await staffIssuer(returnedRows(t, [action])).prepareSend(Buffer.alloc(32), firm, request,
    { operation: 'correct', target: reference, email }) === null, true));

test('a cancellation never accepts a dispatch', async t =>
  assert.equal(await staffIssuer(returnedRows(t, [{ ...action, delivery: null }])).cancel(
    Buffer.alloc(32), firm, request, reference) === null, true));

for (const [reason, rows] of [
  ['missing', []], ['ambiguous', [{ outcome: 'unknown' }, { outcome: 'unknown' }]],
  ['contradictory', [{ outcome: 'sent' }]],
] as const) {
  test('a ' + reason + ' observation cannot confirm delivery', async t =>
    assert.equal(await staffObserver(returnedRows(t, rows)).finish(dispatch, 'unknown') === null, true));
}

test('a late observation needs positive confirmation', async t =>
  assert.equal(await staffObserver(returnedRows(t, [{ outcome: null }])).confirm(dispatch, correlation), false));

test('reconciliation withholds ambiguous recovery data', async t =>
  assert.equal(await staffObserver(returnedRows(t, [offer, offer])).reconcile(firm, request) === null, true));

test('reconciliation exposes only the bounded offer status', async t => {
  const result = await staffObserver(returnedRows(t, [action])).reconcile(firm, request);
  const expected = { reference, expiresAt: offer.expires_at, delivery: 'unknown' };
  assert.equal(isDeepStrictEqual(result, expected), true, 'expected only the bounded offer status');
});

const route = { firm, reference, tenant: 'north', email };
for (const [reason, rows] of [
  ['no dispatch', []], ['ambiguous dispatch', [route, route]],
  ['different offer', [{ ...route, reference: request }]],
  ['different recipient', [{ ...route, email: 'Staff@example.test' }]],
  ['invalid firm', [{ ...route, firm: 'unknown' }]],
  ['missing tenant', [{ ...route, tenant: '' }]],
  ['invalid tenant', [{ ...route, tenant: 'two parts' }]],
] as const) {
  test('delivery withholds the staff invitation route for ' + reason, async t => {
    const issuer = staffIssuer(returnedRows(t, rows));
    assert.equal(await issuer.delivery(dispatch, correlation, email, reference) === null, true);
  });
}

test('delivery returns only the confirmed offer firm and tenant', async t => {
  const issuer = staffIssuer(returnedRows(t, [route]));
  const result = await issuer.delivery(dispatch, correlation, email, reference);
  assert.equal(isDeepStrictEqual(result, { firm, tenant: route.tenant }), true);
});
