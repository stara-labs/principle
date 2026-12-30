import { once } from 'node:events';
import { request } from 'node:http';
import { buffer } from 'node:stream/consumers';
import { isDeepStrictEqual } from 'node:util';
import { generateKeyPair, SignJWT } from 'jose';
import { accountServer } from '../../../../apps/operator/accounts/server.ts';
import { createIdentityServer } from '../../../../apps/operator/identity/server.ts';
import { createOperatorServer } from '../../../../apps/operator/server/operator-panel.ts';
import { principal, syntheticSink } from '../../../../apps/operator/server/service.ts';

const origin = 'https://operator.example.test';
const project = 'operator-fixture';
const tenantId = 'operators-only';
const audience = '/projects/1/global/backendServices/';
const apiKey = 'local-client';
const setupKey = 'IV4GC3LQNRSS243FOR2XALLUMVZXILLLMV4SC';

// The simulated clock orders the password, enrollment and later MFA sign-in
// in distinct seconds, even when the browser completes all three within one.
async function assertions(binding, { uid, enrolled, setupError }) {
  const [iap, tenant] = await Promise.all([generateKeyPair('ES256'), generateKeyPair('RS256')]);
  const now = Math.floor(Date.now() / 1000);
  const { email, subject } = binding;
  const assertion = audience => new SignJWT({ email })
    .setProtectedHeader({ alg: 'ES256' }).setSubject(subject).setIssuer('https://cloud.google.com/iap')
    .setAudience(audience).setIssuedAt(now).setExpirationTime(now + 600).sign(iap.privateKey);
  const factor = { mfaEnrollmentId: 'first', totpInfo: {}, enrolledAt: new Date((now - 3) * 1000).toISOString() };
  const sign = (authTime, claims) => new SignJWT({
    email, email_verified: true, auth_time: authTime,
    firebase: { tenant: tenantId, sign_in_provider: 'password', ...claims },
  }).setProtectedHeader({ alg: 'RS256', kid: 'local' }).setSubject(uid)
    .setIssuer('https://securetoken.google.com/' + project).setAudience(project)
    .setIssuedAt(now).setExpirationTime(now + 3600).sign(tenant.privateKey);
  const [passwordToken, mfaToken] = await Promise.all([
    sign(now - 5, {}),
    sign(now - 1, { sign_in_second_factor: 'totp', second_factor_identifier: factor.mfaEnrollmentId }),
  ]);
  const user = {
    localId: uid, email, emailVerified: true, tenantId, validSince: String(now - 30), mfaInfo: enrolled ? [factor] : [],
  };
  return {
    user, factor, passwordToken, mfaToken, setupError, assertion, iapKey: async () => iap.publicKey,
    provider: {
      signingKey: async () => tenant.publicKey,
      lookup: async (profile, id) => {
        if (profile.project !== project || profile.tenantId !== tenantId || id !== uid) return null;
        return { users: [user] };
      },
    },
  };
}

async function listen(t, server, assertion) {
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  return { port: server.address().port, assertion: await assertion };
}

// Synthetic TLS edge. Forward only to the two loopback listeners, with their
// own signed IAP audiences. All other external requests are intercepted.
async function localService(route, service) {
  const incoming = route.request();
  const url = new URL(incoming.url());
  const headers = await incoming.allHeaders();
  headers.host = url.host;
  headers['x-principle-client-ip'] = '192.0.2.1';
  headers['x-goog-iap-jwt-assertion'] = service.assertion;
  const outgoing = request({
    host: '127.0.0.1', port: service.port, headers, method: incoming.method(), path: url.pathname + url.search,
  });
  outgoing.end(incoming.postDataBuffer());
  const [result] = await once(outgoing, 'response');
  const output = {};
  for (const [key, value] of Object.entries(result.headers)) {
    output[key] = Array.isArray(value) ? value.join('\n') : value;
  }
  return route.fulfill({ status: result.statusCode, headers: output, body: await buffer(result) });
}

function confirmFactor(user, factor, passwordToken, setupError) {
  if (setupError && setupError !== 'interrupted') return { error: setupError };
  user.mfaInfo = [factor];
  // The factor may already exist when the browser loses the reply.
  if (setupError === 'interrupted') return { interrupted: true };
  return { idToken: passwordToken };
}

function tenantReply(path, data, { user, factor, passwordToken, mfaToken, setupError, password }) {
  const matches = fields => isDeepStrictEqual(data, { tenantId, ...fields });
  if (path === '/v1/accounts:signInWithPassword' &&
    matches({ email: user.email, password: password ?? 'fixture', returnSecureToken: true })) {
    if (!user.mfaInfo.length) return { idToken: passwordToken };
    return { mfaPendingCredential: 'local', mfaInfo: user.mfaInfo };
  }
  if (!user.mfaInfo.length) {
    if (path === '/v2/accounts/mfaEnrollment:start' && matches({ idToken: passwordToken, totpEnrollmentInfo: {} })) {
      return { totpSessionInfo: {
        sessionInfo: 'setup', sharedSecretKey: setupKey + '===',
        finalizeEnrollmentTime: new Date(Date.now() + 300_000).toISOString(),
        verificationCodeLength: 6, periodSec: 30, hashingAlgorithm: 'SHA1',
      } };
    }
    if (path === '/v2/accounts/mfaEnrollment:finalize' && matches({
      idToken: passwordToken,
      displayName: 'Authenticator app',
      totpVerificationInfo: { sessionInfo: 'setup', verificationCode: '123456' },
    })) {
      return confirmFactor(user, factor, passwordToken, setupError);
    }
    return null;
  }
  if (path === '/v2/accounts/mfaSignIn:finalize' && matches({
    mfaPendingCredential: 'local', mfaEnrollmentId: factor.mfaEnrollmentId,
    totpVerificationInfo: { verificationCode: '012345' },
  })) return { idToken: mfaToken };
  return null;
}

function syntheticTenant(route, url, tenant, directory) {
  const request = route.request();
  const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'content-type' };
  if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
  if (request.method() !== 'POST' || url.search !== '?key=' + apiKey) return route.abort();
  const json = tenantReply(url.pathname, request.postDataJSON(), tenant);
  // The management lookup and the sign-in provider observe the same enrollment.
  if (directory && tenant.user.mfaInfo.length) {
    const record = directory.users.get(tenant.user.localId);
    if (record) record.mfaInfo = tenant.user.mfaInfo;
  }
  if (!json) return route.fulfill({ status: 400, headers });
  if (json.interrupted) return route.abort('connectionreset');
  return route.fulfill({ status: json.error?.code ?? 200, headers, json });
}

async function serveOperator(t, context, binding, { sessions, panel, deliveries }, account, entries = [[binding, panel]], directory) {
  const tenant = await assertions(binding, account);
  if (directory) {
    Object.defineProperty(tenant, 'password', { get() {
      const record = directory.users.get(binding.uid);
      if (!record || record.disabled || record.email !== binding.email || !record.emailVerified) return 'disabled';
      return record.password;
    } });
  }
  const { assertion, iapKey, provider } = tenant;
  const profile = { origin, apiKey, tenantId, project, audience: audience + '1', operators: entries.map(([item]) => item) };
  const identity = createIdentityServer({
    directory: directory && sessions.directory,
    profile, sessions, iapKey, provider, webRoot: process.env.IDENTITY_WEB_ROOT ?? 'apps/operator/sign-in/dist',
  });
  const accounts = directory && await listen(t, accountServer({
    origin, audience: audience + '3', iapKey, domain: 'example.test',
    change: directory.change, provider: directory.provider,
    webRoot: process.env.ACCOUNTS_WEB_ROOT ?? 'apps/operator/accounts/dist',
  }), assertion(audience + '3'));
  const panelProfile = { ...profile, audience: audience + '2' };
  const principals = new Map(entries.map(([item, access]) => [item.actor, access]));
  const app = createOperatorServer({
    directory: Boolean(directory), origin, webRoot: process.env.OPERATOR_WEB_ROOT ?? 'apps/operator/web/dist', denied() {}, controlFailed() {},
    resolve: (_digest, assertion) => principal(panelProfile, principals, assertion, iapKey),
    observer: deliveries, send: syntheticSink(deliveries),
  });
  const [issuer, operator] = await Promise.all([
    listen(t, identity, assertion(profile.audience)), listen(t, app, assertion(panelProfile.audience)),
  ]);
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://identitytoolkit.googleapis.com') return syntheticTenant(route, url, tenant, directory);
    if (url.origin !== origin) return route.abort();
    if (accounts && url.pathname.startsWith('/internal/operators')) return localService(route, accounts);
    const signIn = url.pathname === '/internal/sign-in' || url.pathname.startsWith('/internal/sign-in/');
    return localService(route, signIn ? issuer : operator);
  });
}

export { origin, serveOperator, setupKey };
