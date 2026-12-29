import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { issuerAccess } from '../../../../apps/operator/identity/database/issuer.repository.ts';
import { issuerSettings } from '../../../../apps/operator/identity/profile.ts';
import { createIdentityServer } from '../../../../apps/operator/identity/server.ts';
import { returnedRows } from '../repository.ts';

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

const [iap, provider] = await Promise.all([generateKeyPair('ES256'), generateKeyPair('RS256')]);
const session = '/internal/sign-in/session';

function assertion(changes: JWTPayload = {}, key = iap.privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    sub: primary.subject, email: primary.email, iss: 'https://cloud.google.com/iap', aud: staging.audience,
    iat: now, exp: now + 300,
  };
  return new SignJWT({ ...claims, ...changes }).setProtectedHeader({ alg: 'ES256' }).sign(key);
}

function idToken(now: number, enrolled: boolean) {
  const password = { tenant: staging.tenantId, sign_in_provider: 'password' };
  const firebase = enrolled
    ? { ...password, sign_in_second_factor: 'totp', second_factor_identifier: 'factor' }
    : password;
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

type Scenario = {
  rows?: unknown[];
  enrolled?: boolean;
  setupExpiresAt?: number;
};

async function listen(t: TestContext, scenario: Scenario = {}) {
  const { rows = [{ changed: true }], enrolled = true, setupExpiresAt } = scenario;
  const profile = settings({ operators: [{ ...primary, setupExpiresAt }, backup] });
  const now = Math.floor(Date.now() / 1000);
  const webRoot = await mkdtemp(join(tmpdir(), 'identity-server-'));
  t.after(() => rm(webRoot, { recursive: true, force: true }));
  const [signed, token] = await Promise.all([assertion(), idToken(now, enrolled)]);
  const factor = { mfaEnrollmentId: 'factor', totpInfo: {}, enrolledAt: new Date((now - 200) * 1000).toISOString() };
  const account = {
    localId: primary.uid, email: primary.email, emailVerified: true, tenantId: profile.tenantId,
    validSince: String(now - 300), mfaInfo: enrolled ? [factor] : [],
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

export { assertion, backup, listen, primary, session, settings, staging };
export type { Submission };
