import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { generateKeyPair } from 'jose';
import { activeSetupExpiry, issuerSettings } from '../../../apps/operator/identity/profile.ts';
import {
  assertion, backup, listen, primary, session, settings, staging, type Submission,
} from '../../integration/fixtures/operator/issuer-http.ts';

const configurationError = { message: 'Operator identity configuration unavailable' };

test('issuer settings retain two distinct named operators', () => {
  assert.equal(settings().operators.length, 2);
});

test('only the named second operator receives a setup deadline', () => {
  const setupExpiresAt = Math.floor(Date.now() / 1000) + 300;
  const config = settings({ operators: [primary, { ...backup, setupExpiresAt }] });
  assert.deepEqual(config.operators.filter(item => item.setupExpiresAt).map(item => item.uid), [backup.uid]);
});

test('the second operator’s setup ends at the exact approved deadline', t => {
  const deadline = 1_800_000_000;
  t.mock.timers.enable({ apis: ['Date'], now: deadline * 1000 });
  const profile = settings({ operators: [primary, { ...backup, setupExpiresAt: deadline }] });
  assert.equal(activeSetupExpiry(profile.operators[1]), undefined);
});

test('the staging issuer cannot start in production', () => {
  assert.throws(() => issuerSettings('production', JSON.stringify(staging)), configurationError);
});

for (const [reason, changes] of Object.entries({
  'a different database instance': { instance: 'other' },
  'the customer origin': { origin: 'https://staging.principle.tax' },
  'a different audience project': { audience: '/projects/123/global/backendServices/456' },
  'an absent tenant': { tenantId: undefined },
  'an invalid browser key': { apiKey: 'invalid' },
  'a shared browser key and issuer credential': { issuerPassword: staging.apiKey },
  'an unexpected credential': { observerPassword: staging.issuerPassword },
  'an empty allowlist': { operators: [] },
  'a shared IAP subject': { operators: [primary, { ...backup, subject: primary.subject }] },
  'a shared account UID': { operators: [primary, { ...backup, uid: primary.uid }] },
  'a shared database role': { operators: [primary, { ...backup, user: primary.user }] },
  'two setup windows in one configuration': {
    operators: [primary, backup].map(operator => ({ ...operator, setupExpiresAt: 1_800_000_000 })),
  },
  'a setup deadline in milliseconds': { operators: [{ ...primary, setupExpiresAt: 1_800_000_000_000 }] },
  'a fractional setup second': { operators: [{ ...primary, setupExpiresAt: 1.5 }] },
  'a setup deadline as text': { operators: [{ ...primary, setupExpiresAt: '1800000000' }] },
  'a null setup deadline': { operators: [{ ...primary, setupExpiresAt: null }] },
  'a nonpositive setup deadline': { operators: [{ ...primary, setupExpiresAt: 0 }] },
  'an operator password': { operators: [{ ...primary, password: staging.issuerPassword }] },
})) {
  test('issuer startup rejects ' + reason, () => assert.throws(() => settings(changes), configurationError));
}

const logout = '/internal/sign-in/logout';
const config = '/internal/sign-in/config';
const setup = '/internal/sign-in/setup';

test('the signed-in operator receives only the three browser sign-in fields', async t => {
  const { send } = await listen(t);
  const result = await send({ path: config, method: 'GET' });
  const expected = { email: primary.email, apiKey: staging.apiKey, tenantId: staging.tenantId };
  assert.ok(isDeepStrictEqual(JSON.parse(result.text), expected), 'Unexpected browser configuration');
});

function firstLogin(t: TestContext) {
  const setupExpiresAt = Math.floor(Date.now() / 1000) + 300;
  return listen(t, { enrolled: false, setupExpiresAt });
}

test('the approved operator receives only the sign-in fields and setup deadline', async t => {
  const setupExpiresAt = Math.floor(Date.now() / 1000) + 300;
  const { send } = await listen(t, { enrolled: false, setupExpiresAt });
  const result = await send({ path: config, method: 'GET' });
  const expected = { email: primary.email, apiKey: staging.apiKey, tenantId: staging.tenantId, setupExpiresAt };
  assert.ok(isDeepStrictEqual(JSON.parse(result.text), expected), 'Unexpected setup configuration');
});

test('another named operator receives no setup deadline', async t => {
  const { send } = await firstLogin(t);
  const iapToken = await assertion({ sub: backup.subject, email: backup.email });
  const result = await send({ path: config, method: 'GET', iapToken });
  assert.equal(Object.hasOwn(JSON.parse(result.text), 'setupExpiresAt'), false);
});

test('expired setup is omitted from sign-in configuration', async t => {
  const { send } = await listen(t, { enrolled: false, setupExpiresAt: Math.floor(Date.now() / 1000) });
  const result = await send({ path: config, method: 'GET' });
  assert.equal(Object.hasOwn(JSON.parse(result.text), 'setupExpiresAt'), false);
});

test('first setup confirms eligibility without granting panel access', async t => {
  const { send, issue, revoke } = await firstLogin(t);
  const result = await send({ path: setup });
  await t.test('approved', () => assert.equal(result.status, 204));
  await t.test('empty response', () => assert.equal(result.text.length, 0));
  await t.test('no session cookie', () => assert.ok(!result.headers['set-cookie']));
  await t.test('no issue', () => assert.equal(issue.mock.callCount(), 0));
  await t.test('no revocation', () => assert.equal(revoke.mock.callCount(), 0));
});

test('password-only proof cannot issue a session even during setup', async t => {
  const { send, issue } = await firstLogin(t);
  const result = await send({ path: session });
  await t.test('denied', () => assert.equal(result.status, 403));
  await t.test('no issue', () => assert.equal(issue.mock.callCount(), 0));
  await t.test('no cookie', () => assert.ok(!result.headers['set-cookie']));
});

test('a first login requires explicit setup approval', async t => {
  const { send } = await listen(t, { enrolled: false });
  assert.equal((await send({ path: setup })).status, 403);
});

test('a different named operator cannot use the approved setup', async t => {
  const { send } = await firstLogin(t);
  const iapToken = await assertion({ sub: backup.subject, email: backup.email });
  assert.equal((await send({ path: setup, iapToken })).status, 403);
});

test('sign-in configuration is never cacheable', async t => {
  const { send } = await listen(t);
  const result = await send({ path: config, method: 'GET' });
  assert.equal(result.headers['cache-control'], 'private, no-store');
});

for (const [reason, changes] of Object.entries({
  'an unlisted subject': { sub: 'accounts.google.com:9876543200' },
  'another named operator’s email': { email: backup.email },
  'an expired assertion': { exp: 1 },
  'an old assertion': { iat: 1 },
  'a different issuer': { iss: 'https://example.test' },
  'a different IAP audience': { aud: 'another-backend' },
  'a shared IAP audience': { aud: [staging.audience, 'another-backend'] },
})) {
  test('sign-in configuration is denied for ' + reason, async t => {
    const { send } = await listen(t);
    const result = await send({ path: config, method: 'GET', iapToken: await assertion(changes) });
    assert.equal(result.status, 403);
  });
}

test('the wrong IAP signing key cannot authorize a panel session', async t => {
  const { send } = await listen(t);
  const other = await generateKeyPair('ES256');
  assert.equal((await send({ iapToken: await assertion({}, other.privateKey) })).status, 403);
});

test('an approved backup operator cannot reuse the primary operator’s MFA proof', async t => {
  const { send } = await listen(t);
  const iapToken = await assertion({ sub: backup.subject, email: backup.email });
  assert.equal((await send({ iapToken })).status, 403);
});

test('the signed-in operator can load a sign-in asset', async t => {
  const { send, webRoot } = await listen(t);
  await mkdir(join(webRoot, 'assets'));
  await writeFile(join(webRoot, 'assets', 'sign-in.js'), 'export {}');
  const result = await send({ path: '/internal/sign-in/assets/sign-in.js', method: 'GET' });
  assert.equal(result.headers['content-type'], 'text/javascript');
});

test('the identity listener does not serve the provisioning panel', async t => {
  const { send } = await listen(t);
  assert.equal((await send({ path: '/internal/onboarding', method: 'GET' })).status, 404);
});

test('an unavailable sign-in page exposes no local file diagnostics', async t => {
  const { send } = await listen(t);
  assert.equal((await send({ path: '/internal/sign-in', method: 'GET' })).text.length, 0);
});

test('the identity listener rejects unsupported methods', async t => {
  const { send } = await listen(t);
  assert.equal((await send({ method: 'PUT' })).status, 405);
});

const deniedSubmissions: Record<string, Submission> = {
  'absent IAP assertion': { iapToken: null },
  'other host': { headers: { host: 'example.test' } },
  'other origin': { headers: { origin: 'https://example.test' } },
  'cross-site request': { headers: { 'sec-fetch-site': 'cross-site' } },
  'other content type': { headers: { 'content-type': 'text/plain' } },
  'extra actor data': { body: idToken => JSON.stringify({ actor: backup.actor, idToken }) },
  'malformed JSON': { body: '{' },
  'array body': { body: '[]' },
  'unknown path': { path: '/internal/unknown' },
  'oversized body': { body: idToken => ' '.repeat(16384) + JSON.stringify({ idToken }) },
};

for (const [reason, submission] of Object.entries(deniedSubmissions)) {
  test('setup submission rejects ' + reason, async t => {
    const { send } = await firstLogin(t);
    const result = await send({ path: setup, ...submission });
    assert.equal(result.status, 403);
  });

  test('session submission rejects ' + reason, async t => {
    const { send, issue } = await listen(t);
    const result = await send(submission);
    await t.test('denied', () => assert.equal(result.status, 403));
    await t.test('no write', () => assert.equal(issue.mock.callCount(), 0));
  });
}

test('one successful write releases the corresponding secure session cookie', async t => {
  const { send, issue } = await listen(t);
  const result = await send();
  const cookie = result.headers['set-cookie'];
  if (cookie?.length !== 1 || issue.mock.callCount() !== 1) throw new Error('Expected one session and cookie');
  const match = /^__Host-operator=([\w-]{43}); Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=(\d+)$/.exec(cookie[0]);
  if (!match) throw new Error('Expected a host-only secure session with a bounded lifetime');
  const [operator, digest, authTime, expiresAt] = issue.mock.calls[0].arguments;
  await t.test('no response content', () => assert.equal(result.status, 204));
  await t.test('named operator', () => assert.equal(operator.actor, primary.actor));
  await t.test('cookie matches stored digest', () => assert.ok(digest.equals(createHash('sha256').update(match[1]).digest())));
  await t.test('five-minute proof deadline', () => assert.equal(expiresAt, authTime + 300));
  await t.test('cookie lifetime reflects time already spent', () => assert.ok(Number(match[2]) > 0 && Number(match[2]) <= 290));
});

for (const [reason, rows] of Object.entries({
  'a denied write': [{ changed: false }],
  'no acknowledgement': [],
  'ambiguous acknowledgements': [{ changed: true }, { changed: true }],
  'an invalid acknowledgement': [{ changed: 1 }],
})) {
  test('the issuer withholds the cookie after ' + reason, async t => {
    const { send, issue } = await listen(t, { rows });
    const result = await send();
    await t.test('single write attempt', () => assert.equal(issue.mock.callCount(), 1));
    await t.test('neutral denial', () => assert.equal(result.status, 403));
    await t.test('no database detail', () => assert.equal(result.text.length, 0));
    await t.test('no cookie', () => assert.ok(!result.headers['set-cookie']));
  });
}

test('a lost database reply releases no cookie and never retries the write', async t => {
  const { send, issue } = await listen(t);
  issue.mock.mockImplementation(async () => { throw new Error('private driver detail'); });
  const result = await send();
  await t.test('one attempt', () => assert.equal(issue.mock.callCount(), 1));
  await t.test('no diagnostics', () => assert.equal(result.text.length, 0));
  await t.test('no cookie', () => assert.ok(!result.headers['set-cookie']));
});

test('a write that finishes after proof expiry cannot release a session', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { send, issue } = await listen(t);
  issue.mock.mockImplementation(async () => {
    t.mock.timers.tick(300_000);
    return true;
  });
  const result = await send();
  await t.test('deadline crossed during write', () => assert.equal(issue.mock.callCount(), 1));
  await t.test('no cookie', () => assert.ok(!result.headers['set-cookie']));
});

test('logout revokes the signed-in operator’s cookie before clearing it', async t => {
  const { send, revoke } = await listen(t);
  const saved = await send();
  const cookie = saved.headers['set-cookie']?.[0].split(';')[0];
  if (!cookie) throw new Error('Expected a session before logout');
  const result = await send({ path: logout, body: '{}', headers: { cookie } });
  if (revoke.mock.callCount() !== 1) throw new Error('Expected one revocation');
  const [operator, digest] = revoke.mock.calls[0].arguments;
  const token = cookie.slice('__Host-operator='.length);
  await t.test('named operator', () => assert.equal(operator.actor, primary.actor));
  await t.test('same session digest', () => assert.ok(digest.equals(createHash('sha256').update(token).digest())));
  await t.test('successful logout', () => assert.equal(result.status, 204));
  const cleared = ['__Host-operator=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0'];
  await t.test('cookie expires', () => assert.ok(isDeepStrictEqual(result.headers['set-cookie'], cleared)));
});

const sample = '__Host-operator=' + 'x'.repeat(43);
for (const [reason, cookie] of Object.entries({ missing: 'other=fixture', short: sample.slice(0, -1), repeated: sample + '; ' + sample })) {
  test('logout denies a ' + reason + ' cookie without revocation', async t => {
    const { send, revoke } = await listen(t);
    await send({ path: logout, body: '{}', headers: { cookie } });
    assert.equal(revoke.mock.callCount(), 0);
  });
}

test('unconfirmed revocation cannot clear the browser cookie', async t => {
  const { send } = await listen(t, { rows: [] });
  const result = await send({ path: logout, body: '{}', headers: { cookie: sample } });
  assert.ok(!result.headers['set-cookie']);
});
