import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import pg from 'pg';
import { deliveryAccess, loadPrivilegeChecks, operatorAccess } from '../../../../apps/operator/server/database/operator.repository.ts';

function fixture(t: TestContext, rows: unknown[]) {
  const pool = new pg.Pool();
  t.after(() => pool.end());
  t.mock.method(pool, 'query', async () => ({ rows }));
  return pool;
}

const checks = await loadPrivilegeChecks();
const id = '11111111-1111-4111-8111-111111111111';
const address = 'operator@example.test';
const panel = { digest: Buffer.alloc(32), evidence: id, email: address, reason: 'initial_administrator_onboarding' };
const row = { status: 'unknown', reference: id, firm: id, invitation: id, attempt: id, address, expires_at: new Date() };

for (const [reason, rows] of [
  ['missing', []], ['duplicate', [{ valid: true }, { valid: true }]], ['nonboolean', [{ valid: 'true' }]],
] as const) {
  test('principal rejects ' + reason + ' permission result', t =>
    assert.rejects(checks.verifyPrincipal(fixture(t, [...rows]), id, address), /configuration unavailable/));
  test('observer rejects ' + reason + ' permission result', t =>
    assert.rejects(checks.verifyObserver(fixture(t, [...rows])), /configuration unavailable/));
  test('recipient confirmation rejects ' + reason + ' result', t =>
    assert.rejects(operatorAccess(fixture(t, [...rows])).confirmRecipient(panel.digest, id, id, address),
      /configuration unavailable/));
  test('request binding rejects ' + reason + ' result', async t =>
    assert.equal(await operatorAccess(fixture(t, [...rows])).isBound(id, address), false));
}

for (const [reason, rows] of [
  ['duplicate', [row, row]], ['wrong address', [{ ...row, address: 'other@example.test' }]],
  ['missing reference', [{ ...row, reference: null }]], ['invalid expiry', [{ ...row, expires_at: new Date(NaN) }]],
  ['unexpected status', [{ ...row, status: 'invalid' }]], ['incomplete handoff', [{ ...row, invitation: null }]],
] as const) {
  test('no dispatch for ' + reason, async t =>
    assert.equal(await operatorAccess(fixture(t, [...rows])).issue(id, panel), null));
}

test('a replay returns a receipt without a second dispatch', async t => {
  const replay = { ...row, attempt: null, invitation: null, address: null, status: 'accepted' };
  assert.equal((await operatorAccess(fixture(t, [replay])).issue(id, panel))?.dispatch, null);
});

test('the queue requires a database clock sample', t => {
  const item = { approval: id, request_id: null, evidence: id, organization: 'Firm', recipient: 'Recipient', email: address,
    replacement: false, firm: null, expiry: null, delivery: null, reference: null, until_at: new Date() };
  return assert.rejects(operatorAccess(fixture(t, [item])).queue(panel.digest), /configuration unavailable/);
});

test('the sink requires one confirmed result', async t => {
  const observer = deliveryAccess(fixture(t, [{ accepted: true }, { accepted: true }]));
  assert.equal(await observer.receive({ address, attempt: id, firm: id, invitation: id, expiresAt: new Date() }), false);
});

test('the observer requires one confirmed result', async t => {
  const observer = deliveryAccess(fixture(t, [{ confirmed: true }, { confirmed: true }]));
  assert.equal(await observer.observe({ attempt: id, verdict: 'accepted' }), false);
});

for (const [state, request, evidence] of [['pending', id, null], ['verified', null, id]] as const) {
  test('the staging panel withholds a non-synthetic ' + state + ' recipient', t => {
    const item = {
      approval: id, request_id: request, evidence, organization: 'Firm', recipient: 'Recipient',
      email: 'recipient@example.org', replacement: false, firm: null, expiry: null, delivery: null,
      reference: null, until_at: new Date(), sampled: new Date(),
    };
    return assert.rejects(operatorAccess(fixture(t, [item])).queue(panel.digest), /configuration unavailable/);
  });
}
