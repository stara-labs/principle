import { once } from 'node:events';
import { request } from 'node:http';
import { buffer } from 'node:stream/consumers';
import { generateKeyPair, SignJWT } from 'jose';
import { createIdentityServer } from '../../../../apps/operator/identity/server.ts';
import { createOperatorServer } from '../../../../apps/operator/server/operator-panel.ts';
import { principal, syntheticSink } from '../../../../apps/operator/server/service.ts';

const origin = 'https://operator.example.test';
const project = 'operator-fixture';
const tenantId = 'operators-only';
const factor = { mfaEnrollmentId: 'first', totpInfo: {} };
const audience = '/projects/1/global/backendServices/';
const apiKey = 'local-client';

async function assertions(binding) {
  const [iap, tenant] = await Promise.all([generateKeyPair('ES256'), generateKeyPair('RS256')]);
  const now = Math.floor(Date.now() / 1000);
  const { email, subject, uid } = binding;
  const assertion = audience => new SignJWT({ email })
    .setProtectedHeader({ alg: 'ES256' }).setSubject(subject).setIssuer('https://cloud.google.com/iap')
    .setAudience(audience).setIssuedAt(now).setExpirationTime(now + 600).sign(iap.privateKey);
  const idToken = await new SignJWT({
    email, email_verified: true, auth_time: now - 1,
    firebase: {
      tenant: tenantId, sign_in_provider: 'password', sign_in_second_factor: 'totp',
      second_factor_identifier: factor.mfaEnrollmentId,
    },
  }).setProtectedHeader({ alg: 'RS256', kid: 'local' }).setSubject(uid)
    .setIssuer('https://securetoken.google.com/' + project).setAudience(project)
    .setIssuedAt(now).setExpirationTime(now + 3600).sign(tenant.privateKey);
  const user = {
    localId: uid, email, emailVerified: true, tenantId, validSince: String(now - 30), mfaInfo: [factor],
  };
  return {
    idToken, assertion, iapKey: async () => iap.publicKey,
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

function syntheticTenant(route, url, binding, idToken) {
  const request = route.request();
  const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'content-type' };
  if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
  const data = request.postDataJSON();
  if (data.tenantId !== tenantId || url.searchParams.get('key') !== apiKey) return route.abort();
  if (url.pathname === '/v1/accounts:signInWithPassword' && data.email === binding.email && data.password === 'fixture') {
    return route.fulfill({ headers, json: { mfaPendingCredential: 'local', mfaInfo: [factor] } });
  }
  if (url.pathname === '/v2/accounts/mfaSignIn:finalize' && data.mfaPendingCredential === 'local' &&
    data.mfaEnrollmentId === factor.mfaEnrollmentId && data.totpVerificationInfo.verificationCode === '012345') {
    return route.fulfill({ headers, json: { idToken } });
  }
  return route.fulfill({ status: 400, headers });
}

async function serveOperator(t, context, binding, { sessions, panel, deliveries }) {
  const { idToken, assertion, iapKey, provider } = await assertions(binding);
  const profile = { origin, apiKey, tenantId, project, audience: audience + '1', operators: [binding] };
  const identity = createIdentityServer({
    profile, sessions, iapKey, provider, webRoot: process.env.IDENTITY_WEB_ROOT ?? 'apps/operator/sign-in/dist',
  });
  const panelProfile = { ...profile, audience: audience + '2' };
  const principals = new Map([[binding.subject, panel]]);
  const app = createOperatorServer({
    origin, webRoot: process.env.OPERATOR_WEB_ROOT ?? 'apps/operator/web/dist', denied() {},
    resolve: (_digest, assertion) => principal(panelProfile, principals, assertion, iapKey),
    observer: deliveries, send: syntheticSink(deliveries),
  });
  const [issuer, operator] = await Promise.all([
    listen(t, identity, assertion(profile.audience)), listen(t, app, assertion(panelProfile.audience)),
  ]);
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://identitytoolkit.googleapis.com') return syntheticTenant(route, url, binding, idToken);
    if (url.origin !== origin) return route.abort();
    const signIn = url.pathname === '/internal/sign-in' || url.pathname.startsWith('/internal/sign-in/');
    return localService(route, signIn ? issuer : operator);
  });
}

export { origin, serveOperator };
