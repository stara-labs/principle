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
    denied() {},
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
  return { operator, origin: host.origin, get, post };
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
  const { operator, post } = await panel(t);
  const write = t.mock.method(operator, 'setFeature', async () => false);
  const response = await post('/internal/api/features', change);
  await t.test('conflict', () => assert.equal(response.status, 409));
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
