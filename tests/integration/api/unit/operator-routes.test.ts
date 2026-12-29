import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createOperatorServer, type Host } from '../../../../apps/operator/server/operator-panel.ts';
import { deliveryAccess, operatorAccess } from '../../../../apps/operator/server/database/operator.repository.ts';
import { returnedRows } from '../../fixtures/repository.ts';

async function panel(t: TestContext) {
  const webRoot = await mkdtemp(join(tmpdir(), 'operator-routes-'));
  t.after(() => rm(webRoot, { recursive: true, force: true }));
  await writeFile(join(webRoot, 'index.html'), '<main>Internal</main>');
  const operator = operatorAccess(returnedRows(t, []));
  const host: Host = {
    origin: '', webRoot,
    resolve: async () => operator,
    observer: deliveryAccess(returnedRows(t, [])),
    send: async () => assert.fail('a read must never send an invitation'),
    denied() {}, controlFailed() {},
  };
  const server = createOperatorServer(host);
  t.after(() => server[Symbol.asyncDispose]());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object', 'operator test requires a loopback port');
  host.origin = 'http://127.0.0.1:' + address.port;
  const headers = { cookie: '__Host-operator=' + 'a'.repeat(43) };
  const get = (path: string) => fetch(host.origin + path, { headers, signal: t.signal });
  const post = (path: string, body: object) => fetch(host.origin + path, {
    method: 'POST', signal: t.signal, body: JSON.stringify(body),
    headers: { ...headers, origin: host.origin, 'content-type': 'application/json' },
  });
  return { operator, host, origin: host.origin, get, post };
}

// A successful check for the other panel must never suffice for this one.
for (const { path, purpose, body } of [
  { path: '/internal/onboarding', purpose: 'queue', body: '<main>Internal</main>' },
  { path: '/internal/api/onboarding', purpose: 'queue', body: '[]' },
  { path: '/internal/features', purpose: 'features', body: '<main>Internal</main>' },
  { path: '/internal/api/features', purpose: 'features', body: '[]' },
] as const) {
  test(path + ' needs an operator session', async t => {
    const { origin } = await panel(t);
    const response = await fetch(origin + path, { signal: t.signal });
    assert.equal(response.status, 403);
  });

  test(path + ' checks its own permission before returning content', async t => {
    const { operator, get } = await panel(t);
    const read = t.mock.method(operator, purpose, async () => { throw new Error('denied'); });
    const response = await get(path);
    await t.test('one check for this permission', () => assert.equal(read.mock.callCount(), 1));
    await t.test('access refused', () => assert.equal(response.status, 403));
    await t.test('no protected content', async () => assert.equal(await response.text(), ''));
  });

  test(path + ' serves the requested representation after authorization', async t => {
    const { operator, get } = await panel(t);
    const read = t.mock.method(operator, purpose, async () => []);
    const response = await get(path);
    await t.test('one authorized read', () => assert.equal(read.mock.callCount(), 1));
    await t.test('success', () => assert.equal(response.status, 200));
    await t.test('page or data', async () => assert.equal(await response.text(), body));
  });
}

const change = {
  firm: '11111111-1111-4111-8111-111111111111', feature: 'memberEntry', enabled: true,
  confirm: 'enable', expected: null, reason: 'approved_rollout',
};

for (const path of ['/internal/onboarding', '/internal/features']) {
  test(path + ' is a page and has no POST handler', async t => {
    const { post } = await panel(t);
    assert.equal((await post(path, change)).status, 404);
  });
}

test('a declined feature command stays a conflict without a retry', async t => {
  const { operator, post, host } = await panel(t);
  const denied = t.mock.method(host, 'denied');
  const write = t.mock.method(operator, 'setFeature', async () => false);
  const response = await post('/internal/api/features', change);
  await t.test('conflict', () => assert.equal(response.status, 409));
  await t.test('one feature denial', () => assert.equal(denied.mock.callCount(), 1));
  await t.test('one feature command', () => assert.equal(write.mock.callCount(), 1));
});

test('an onboarding command needs a current assignment', async t => {
  const { operator, post } = await panel(t);
  const issue = t.mock.method(operator, 'issue', async () => null);
  const response = await post('/internal/api/onboarding', {
    key: 'expired', email: 'admin@example.test', confirm: 'issue', reason: 'initial_administrator_onboarding',
  });
  await t.test('assignment denied', () => assert.equal(response.status, 403));
  await t.test('no invitation issued', () => assert.equal(issue.mock.callCount(), 0));
});

const onboarding = '/internal/api/onboarding';
const verify = { email: 'first@example.test', confirm: 'verify', reason: 'existing_contact_confirmed' };
const invite = { email: verify.email, confirm: 'issue', reason: 'initial_administrator_onboarding' };

async function pendingSelection(t: TestContext) {
  const { operator, get, post, host } = await panel(t);
  const entry = {
    approval: change.firm, organization: 'River CPA', recipient: 'Taylor Reed', email: verify.email,
    replacement: false, firm: null, reference: null, expiry: null, delivery: null, until: new Date(), remaining: 1000,
  };
  const read = t.mock.method(operator, 'queue', async () => [{ ...entry, request: 'pending', evidence: null }]);
  const issue = t.mock.method(operator, 'issue', async () => null);
  const record = t.mock.method(operator, 'confirmRecipient', async () => true);
  const [view] = await (await get(onboarding)).json();
  assert.ok(view?.key, 'Expected an assigned selection key');
  return { key: view.key, view, record, issue, host, post, get,
    verified: () => read.mock.mockImplementation(async () => [{ ...entry, request: null, evidence: 'verified' }]) };
}

for (const [label, command] of [
  ['issue before verification', invite],
  ['address mismatch', { ...verify, email: 'First@example.test' }],
  ['unexpected approval override', { ...verify, approval: change.firm }],
  ['missing contact verification', { ...verify, reason: null }],
] as const) {
  test('pending assignment rejects ' + label, async t => {
    const { key, record, issue, post } = await pendingSelection(t);
    const response = await post(onboarding, { ...command, key });
    await t.test('denied', () => assert.equal(response.status, 403));
    await t.test('no verification', () => assert.equal(record.mock.callCount(), 0));
    await t.test('no invitation', () => assert.equal(issue.mock.callCount(), 0));
  });
}

test('verification does not authorize an invitation with the previous selection', async t => {
  const { key, view, verified, record, issue, post, get } = await pendingSelection(t);
  await t.test('no approval reference in the public view', () => assert.equal(view.approval, undefined));
  const response = await post(onboarding, { ...verify, key });
  assert.equal(response.status, 200, 'Expected confirmation before reloading the verified selection');
  verified();
  const [next] = await (await get(onboarding)).json();
  await t.test('fresh evidence changes the key', () => assert.notEqual(next.key, key));
  await t.test('stale issuance is refused', async () =>
    assert.equal((await post(onboarding, { ...invite, key })).status, 403));
  await t.test('only one verification', () => assert.equal(record.mock.callCount(), 1));
  await t.test('no invitation', () => assert.equal(issue.mock.callCount(), 0));
});

for (const [label, error, expected] of [
  ['ordinary session expiry', Object.assign(new Error('unavailable'), { code: 'P0001' }), 'denied'],
  ['unavailable audit store', new Error('private fixture detail'), 'failed'],
] as const) {
  test('monitoring distinguishes ' + label, async t => {
    const { host, get, operator } = await panel(t);
    const signals: string[] = [];
    host.denied = () => signals.push('denied');
    host.controlFailed = () => signals.push('failed');
    t.mock.method(operator, 'queue', async () => { throw error; });
    const response = await get(onboarding);
    await t.test('one bounded signal', () => assert.deepEqual(signals, [expected]));
    await t.test('request fails closed', () => assert.equal(response.status, 403));
    await t.test('no diagnostics in the response', async () => assert.equal(await response.text(), ''));
  });
}

test('a lost delivery response alerts once without another send', async t => {
  const { host, verified, get, post, issue } = await pendingSelection(t);
  verified();
  const [item] = await (await get(onboarding)).json();
  assert.ok(item?.key, 'Expected a verified selection before dispatch');
  const expiresAt = new Date();
  issue.mock.mockImplementation(async () => ({
    dispatch: { address: verify.email, firm: change.firm, invitation: 'offer', attempt: 'original', expiresAt },
    receipt: { firm: change.firm, reference: 'support', expiresAt, status: 'unknown' as const },
  }));
  const send = t.mock.method(host, 'send', async () => { throw new Error(verify.email); });
  const signal = t.mock.method(host, 'controlFailed');
  const response = await post(onboarding, { key: item.key, ...invite });
  await t.test('one delivery attempt', () => assert.equal(send.mock.callCount(), 1));
  await t.test('one control failure', () => assert.equal(signal.mock.callCount(), 1));
  await t.test('no payload in telemetry', () => assert.deepEqual(signal.mock.calls[0]?.arguments, []));
  await t.test('operator sees an unknown result', async () => assert.equal((await response.json()).status, 'unknown'));
});

test('a declined verification is an ordinary denial', async t => {
  const { host, key, record, post } = await pendingSelection(t);
  const signals: string[] = [];
  host.denied = () => signals.push('denied');
  host.controlFailed = () => signals.push('failed');
  record.mock.mockImplementation(async () => false);
  const response = await post(onboarding, { key, ...verify });
  await t.test('stale confirmation stays a conflict', () => assert.equal(response.status, 409));
  await t.test('one denial signal', () => assert.deepEqual(signals, ['denied']));
});

for (const cause of ['no receipt', 'exception']) {
  test('unconfirmed issuance after ' + cause, async t => {
    const { host, verified, get, post, issue } = await pendingSelection(t);
    verified();
    const [item] = await (await get(onboarding)).json();
    assert.ok(item?.key, 'Expected a verified selection before dispatch');
    if (cause === 'exception') issue.mock.mockImplementation(async () => { throw new Error(verify.email); });
    const signals: string[] = [];
    host.denied = () => signals.push('denied');
    host.controlFailed = () => signals.push('failed');
    const send = t.mock.method(host, 'send', async () => null);
    const response = await post(onboarding, { key: item.key, ...invite });
    await t.test('unknown result stays a conflict', () => assert.equal(response.status, 409));
    await t.test('one control signal', () => assert.deepEqual(signals, ['failed']));
    await t.test('no delivery', () => assert.equal(send.mock.callCount(), 0));
  });
}
