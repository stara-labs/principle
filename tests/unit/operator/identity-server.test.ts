import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { issuerAccess } from '../../../apps/operator/identity/database/issuer.repository.ts';
import { issuerSettings } from '../../../apps/operator/identity/profile.ts';
import { createIdentityServer } from '../../../apps/operator/identity/server.ts';
import { returnedRows } from '../../integration/fixtures/repository.ts';

const primary = {
  subject: 'accounts.google.com:1234567890', email: 'fixture.primary@stara.co', uid: 'operator-a',
  actor: '11111111-1111-4111-8111-111111111111', user: 'principle_staging_operator_primary',
};
const backup = {
  subject: 'accounts.google.com:9876543210', email: 'fixture.backup@stara.co', uid: 'operator-b',
  actor: '22222222-2222-4222-8222-222222222222', user: 'principle_staging_operator_backup',
};
const staging = {
  environment: 'staging', origin: 'https://admin.staging.principle.tax', project: 'principle-staging-202611',
  instance: 'principle-staging-202611:us-central1:principle-staging-prisma', database: 'principle_staging',
  audience: '/projects/819610010044/global/backendServices/123456',
  tenantId: 'operators', apiKey: 'AIza' + 'x'.repeat(35), issuerPassword: 'x'.repeat(32),
  operators: [primary, backup],
};

function settings(changes = {}) {
  return issuerSettings('staging', JSON.stringify({ ...staging, ...changes }));
}

test('issuer settings retain two distinct named operators', () => {
  assert.equal(settings().operators.length, 2);
});

test('the staging issuer cannot start in production', () => {
  assert.throws(() => issuerSettings('production', JSON.stringify(staging)));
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
  'an operator password': { operators: [{ ...primary, password: staging.issuerPassword }] },
})) {
  test('issuer startup rejects ' + reason, () => assert.throws(() => settings(changes)));
}

const [iap, provider] = await Promise.all([generateKeyPair('ES256'), generateKeyPair('RS256')]);
const session = '/internal/sign-in/session';
const logout = '/internal/sign-in/logout';
const config = '/internal/sign-in/config';

function assertion(changes: JWTPayload = {}, key = iap.privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    sub: primary.subject, email: primary.email, iss: 'https://cloud.google.com/iap', aud: staging.audience,
    iat: now, exp: now + 300,
  };
  return new SignJWT({ ...claims, ...changes }).setProtectedHeader({ alg: 'ES256' }).sign(key);
}

function idToken(now: number) {
  const firebase = {
    tenant: staging.tenantId, sign_in_provider: 'password',
    sign_in_second_factor: 'totp', second_factor_identifier: 'factor',
  };
  return new SignJWT({
    iss: 'https://securetoken.google.com/' + staging.project, aud: staging.project,
    sub: primary.uid, email: primary.email, email_verified: true, firebase,
    auth_time: now - 10, iat: now, exp: now + 3600,
  }).setProtectedHeader({ alg: 'RS256', kid: 'fixture' }).sign(provider.privateKey);
}

type Submission = {
  path?: string; method?: string; headers?: Record<string, string>;
  body?: string | ((token: string) => string); iapToken?: string | null;
};

async function listen(t: TestContext, rows: unknown[] = [{ changed: true }]) {
  const profile = settings();
  const now = Math.floor(Date.now() / 1000);
  const webRoot = await mkdtemp(join(tmpdir(), 'identity-server-'));
  t.after(() => rm(webRoot, { recursive: true, force: true }));
  const [signed, token] = await Promise.all([assertion(), idToken(now)]);
  const account = {
    localId: primary.uid, email: primary.email, emailVerified: true, tenantId: profile.tenantId,
    validSince: String(now - 300), mfaInfo: [{ mfaEnrollmentId: 'factor', totpInfo: {} }],
  };
  const sessions = issuerAccess(returnedRows(t, rows));
  const issue = t.mock.method(sessions, 'issue');
  const revoke = t.mock.method(sessions, 'revoke');
  const server = createIdentityServer({
    profile, webRoot, sessions, iapKey: async () => iap.publicKey,
    provider: { signingKey: async () => provider.publicKey, lookup: async () => ({ users: [account] }) },
  });
  t.after(() => server[Symbol.asyncDispose]());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('A loopback listener is required');
  const port = address.port;

  async function send({ path = session, method = 'POST', headers, body, iapToken = signed }: Submission = {}) {
    const requestHeaders: Record<string, string> = {
      host: new URL(profile.origin).host, origin: profile.origin, 'sec-fetch-site': 'same-origin',
      'content-type': 'application/json', ...headers,
    };
    if (iapToken) requestHeaders['x-goog-iap-jwt-assertion'] = iapToken;
    const client = request({
      hostname: '127.0.0.1', port, method, path, headers: requestHeaders, agent: false, signal: t.signal,
    });
    const received = once(client, 'response');
    const content = typeof body === 'function' ? body(token) : body ?? JSON.stringify({ idToken: token });
    client.end(method === 'POST' ? content : undefined);
    const [response] = await received as [IncomingMessage];
    let text = '';
    for await (const chunk of response) text += chunk;
    return { status: response.statusCode, headers: response.headers, text };
  }
  return { send, issue, revoke, webRoot };
}

test('the signed-in operator receives only the three browser sign-in fields', async t => {
  const { send } = await listen(t);
  const result = await send({ path: config, method: 'GET' });
  const expected = { email: primary.email, apiKey: staging.apiKey, tenantId: staging.tenantId };
  assert.ok(isDeepStrictEqual(JSON.parse(result.text), expected), 'Unexpected browser configuration');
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
    const { send, issue } = await listen(t, rows);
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
  const { send } = await listen(t, []);
  const result = await send({ path: logout, body: '{}', headers: { cookie: sample } });
  assert.ok(!result.headers['set-cookie']);
});
