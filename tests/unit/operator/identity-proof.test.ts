import assert from 'node:assert/strict';
import { beforeEach, test, type TestContext } from 'node:test';
import { generateKeyPair, importX509, SignJWT, type JWTPayload } from 'jose';
import { verifyOperatorProof, verifySetupProof, type ProofDependencies } from '../../../apps/operator/identity/proof.ts';
import { certificate } from '../../integration/fixtures/identity/certificate.ts';

const profile = { project: 'example-project', tenantId: 'operators' };
const binding = {
  subject: 'accounts.google.com:1234567890', email: 'operator@example.test', uid: 'named-operator',
  actor: 'synthetic-actor', user: 'named-principal',
};
const password = { tenant: profile.tenantId, sign_in_provider: 'password' };
const firebase = {
  ...password,
  sign_in_second_factor: 'totp', second_factor_identifier: 'enrollment',
};
const now = 1_800_000_000;
const authTime = now - 30;
const claims = {
  iss: 'https://securetoken.google.com/' + profile.project, aud: profile.project, sub: binding.uid,
  email: binding.email, email_verified: true, auth_time: authTime, iat: now, exp: now + 3600, firebase,
};
const enrollment = {
  mfaEnrollmentId: 'enrollment', totpInfo: {}, enrolledAt: new Date((authTime - 500) * 1000).toISOString(),
};
const unenrolled = {
  tenantId: profile.tenantId, localId: binding.uid, email: binding.email, emailVerified: true,
  validSince: String(now - 600),
};
const account = { ...unenrolled, mfaInfo: [enrollment] };
const { privateKey, cert } = certificate();
const publicKey = await importX509(cert, 'RS256');
const dependencies: ProofDependencies = {
  signingKey: async () => publicKey,
  lookup: async () => ({ users: [{ ...account, disabled: false }] }),
};

beforeEach(t => {
  if (!('mock' in t)) throw new Error('A per-test clock is required');
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: now * 1000 });
});

function sign(changes: JWTPayload = {}, header = { alg: 'RS256', kid: 'fixture' }) {
  return new SignJWT({ ...claims, ...changes }).setProtectedHeader(header).sign(privateKey);
}

async function verify(changes: JWTPayload = {}, overrides: Partial<ProofDependencies> = {}) {
  return verifyOperatorProof(await sign(changes), binding, profile, { ...dependencies, ...overrides });
}

test('the current named operator receives only a five-minute window from authentication', async () => {
  assert.deepEqual(await verify(), { authTime, expiresAt: authTime + 300 });
});

test('the signed expiry can shorten that window', async () => {
  assert.equal((await verify({ exp: now + 15 }))?.expiresAt, now + 15);
});

test('a different signer cannot establish the operator identity', async () => {
  const other = await generateKeyPair('RS256');
  assert.equal(await verify({}, { signingKey: async () => other.publicKey }), null);
});

test('a missing signing key identifier prevents verification', async () => {
  const token = await sign({}, { alg: 'RS256', kid: '' });
  assert.equal(await verifyOperatorProof(token, binding, profile, dependencies), null);
});

test('a different signature algorithm is refused even with the known key', async () => {
  const token = await sign({}, { alg: 'RS512', kid: 'fixture' });
  assert.equal(await verifyOperatorProof(token, binding, profile, dependencies), null);
});

for (const [reason, changes] of Object.entries({
  'another issuer': { iss: 'https://securetoken.google.com/unrelated' },
  'another audience': { aud: 'another-project' },
  'a shared audience': { aud: [profile.project, 'another-project'] },
  'another operator UID': { sub: 'other-operator' },
  'a different email spelling': { email: 'Operator@example.test' },
  'an unverified address': { email_verified: false },
  'a customer tenant': { firebase: { ...firebase, tenant: 'customers' } },
  'a non-password sign-in': { firebase: { ...firebase, sign_in_provider: 'google.com' } },
  'no second factor': { firebase: { ...firebase, sign_in_second_factor: undefined } },
  'a phone factor': { firebase: { ...firebase, sign_in_second_factor: 'phone' } },
  'no enrollment identifier': { firebase: { ...firebase, second_factor_identifier: undefined } },
  'the five-minute boundary despite a refreshed token': { auth_time: now - 300 },
  'authentication after token issue': { auth_time: now - 5, iat: now - 10 },
  'fractional authentication time': { auth_time: authTime + 0.5 },
  'a future issue time': { iat: now + 1 },
  'an expired token': { iat: now - 5, exp: now },
  'a lifetime above one hour': { exp: now + 3601 },
})) {
  test('signed proof is denied for ' + reason, async () => {
    assert.equal(await verify(changes), null);
  });
}

test('invalid claims trigger no privileged account request', async t => {
  const lookup = t.mock.fn(dependencies.lookup);
  await verify({ sub: 'another-operator' }, { lookup });
  assert.equal(lookup.mock.callCount(), 0);
});

for (const [reason, users] of Object.entries({
  'a deleted account': [],
  'multiple accounts': [account, account],
  'another tenant': [{ ...account, tenantId: 'customers' }],
  'another UID': [{ ...account, localId: 'other-operator' }],
  'an address change': [{ ...account, email: 'other@example.test' }],
  'an unverified address': [{ ...account, emailVerified: false }],
  'a disabled account': [{ ...account, disabled: true }],
  'a malformed disabled flag': [{ ...account, disabled: 'false' }],
  'an explicit null disabled flag': [{ ...account, disabled: null }],
  'a missing revocation cutoff': [{ ...account, validSince: undefined }],
  'a malformed revocation cutoff': [{ ...account, validSince: '0' }],
  'revocation in the authentication second': [{ ...account, validSince: String(authTime) }],
  'revocation before token refresh': [{ ...account, validSince: String(authTime + 1) }],
  'a removed factor': [{ ...account, mfaInfo: [] }],
  'a replacement authenticator': [{ ...account, mfaInfo: [{ ...enrollment, mfaEnrollmentId: 'new' }] }],
  'an ambiguous enrollment': [{ ...account, mfaInfo: [enrollment, enrollment] }],
  'a matching ID without TOTP': [{ ...account, mfaInfo: [{ ...enrollment, totpInfo: undefined }] }],
  'a second different factor': [{ ...account, mfaInfo: [enrollment, { ...enrollment, mfaEnrollmentId: 'other' }] }],
})) {
  test('current standing denies ' + reason, async () => {
    assert.equal(await verify({}, { lookup: async () => ({ users }) }), null);
  });
}

for (const [reason, enrolledAt] of Object.entries({
  'no time': undefined,
  'a numeric time': authTime - 1,
  'a date without a time zone': '2026-01-01T12:00:00',
  'an invalid month': '2026-13-01T12:00:00Z',
  'a nonexistent calendar day': '2026-02-29T12:00:00Z',
  'the same second as authentication': new Date(authTime * 1000).toISOString(),
  'a later time than authentication': new Date((authTime + 1) * 1000).toISOString(),
})) {
  test('session proof is denied when enrollment has ' + reason, async () => {
    const user = { ...account, mfaInfo: [{ ...enrollment, enrolledAt }] };
    assert.equal(await verify({}, { lookup: async () => ({ users: [user] }) }), null);
  });
}

test('a fresh sign-in after a nanosecond-precision enrollment is accepted', async () => {
  const enrolledAt = new Date((authTime - 1) * 1000).toISOString().replace('.000Z', '.999999999Z');
  const user = { ...account, mfaInfo: [{ ...enrollment, enrolledAt }] };
  assert.equal((await verify({}, { lookup: async () => ({ users: [user] }) }))?.authTime, authTime);
});

test('a second verification observes account disablement even for the same proof', async () => {
  const token = await sign();
  const current = { ...account, disabled: false };
  const provider = { ...dependencies, lookup: async () => ({ users: [current] }) };
  const first = await verifyOperatorProof(token, binding, profile, provider);
  if (!first) throw new Error('Expected a valid operator before disablement');
  current.disabled = true;
  assert.equal(await verifyOperatorProof(token, binding, profile, provider), null);
});

test('an unavailable provider returns a neutral denial', async () => {
  const lookup = async () => { throw new Error('provider detail'); };
  assert.equal(await verify({}, { lookup }), null);
});

test('freshness is checked again after an account read crosses the deadline', async t => {
  const lookup = async () => {
    t.mock.timers.tick(1000);
    return { users: [account] };
  };
  assert.equal(await verify({ auth_time: now - 299 }, { lookup }), null);
});

test('the time budget also bounds a reader that never settles', async t => {
  const lookup = () => {
    t.mock.timers.tick(5000);
    return new Promise<never>(() => {});
  };
  assert.equal(await verify({}, { lookup }), null);
});

const approved = { ...binding, setupExpiresAt: now + 300 };
const setupProvider = { ...dependencies, lookup: async () => ({ users: [unenrolled] }) };

async function checkSetup(changes: JWTPayload = {}, overrides: Partial<ProofDependencies> = {}) {
  const token = await sign({ firebase: password, ...changes });
  return verifySetupProof(token, approved, profile, { ...setupProvider, ...overrides });
}

test('an approved first enrollment accepts an account without a factor list', async () => {
  assert.equal(await checkSetup(), true);
});

test('an explicitly empty factor list also permits first setup', async () => {
  const lookup = async () => ({ users: [{ ...unenrolled, mfaInfo: [] }] });
  assert.equal(await checkSetup({}, { lookup }), true);
});

for (const [reason, changes] of Object.entries({
  'an unverified email': { email_verified: false },
  'a different UID': { sub: 'other-operator' },
  'a different tenant': { firebase: { ...password, tenant: 'other' } },
  'a different provider': { firebase: { ...password, sign_in_provider: 'google.com' } },
  'a completed MFA sign-in': { firebase },
  'a partial factor claim': { firebase: { ...password, sign_in_second_factor: 'totp' } },
  'a stray enrollment ID': { firebase: { ...password, second_factor_identifier: 'old' } },
  'a refreshed proof at the five-minute boundary': { auth_time: now - 300 },
})) {
  test('setup denies ' + reason, async () => {
    assert.equal(await checkSetup(changes), false);
  });
}

for (const [reason, user] of Object.entries({
  'a disabled account': { ...unenrolled, disabled: true },
  'a revoked sign-in': { ...unenrolled, validSince: String(authTime) },
  'another tenant': { ...unenrolled, tenantId: 'another' },
  'a different account': { ...unenrolled, localId: 'other-operator' },
  'a changed address': { ...unenrolled, email: 'other@example.test' },
  'an unverified address': { ...unenrolled, emailVerified: false },
  'an existing authenticator': account,
  'another factor type': { ...unenrolled, mfaInfo: [{ phoneInfo: 'masked' }] },
  'an unreadable factor': { ...unenrolled, mfaInfo: [null] },
  'a null factor list': { ...unenrolled, mfaInfo: null },
  'a malformed factor list': { ...unenrolled, mfaInfo: {} },
})) {
  test('setup account check denies ' + reason, async () => {
    assert.equal(await checkSetup({}, { lookup: async () => ({ users: [user] }) }), false);
  });
}

for (const [reason, operator] of Object.entries({
  'no approval': binding,
  'a future approval': { ...binding, setupExpiresAt: now + 901 },
  'an expired approval': { ...binding, setupExpiresAt: now },
  'a login predating approval': { ...binding, setupExpiresAt: authTime + 901 },
})) {
  test('setup rejects ' + reason, async () => {
    const token = await sign({ firebase: password });
    assert.equal(await verifySetupProof(token, operator, profile, setupProvider), false);
  });

  test('no privileged setup read for ' + reason, async t => {
    const lookup = t.mock.fn(setupProvider.lookup);
    const token = await sign({ firebase: password });
    await verifySetupProof(token, operator, profile, { ...setupProvider, lookup });
    assert.equal(lookup.mock.callCount(), 0);
  });
}

test('setup rechecks the approval deadline after the account lookup', async t => {
  const operator = { ...binding, setupExpiresAt: now + 1 };
  const token = await sign({ firebase: password });
  const lookup = async () => {
    t.mock.timers.tick(1000);
    return { users: [unenrolled] };
  };
  assert.equal(await verifySetupProof(token, operator, profile, { ...setupProvider, lookup }), false);
});

test('a second setup check observes enrollment even for the same password proof', async () => {
  const token = await sign({ firebase: password });
  const user = { ...unenrolled, mfaInfo: [] as typeof enrollment[] };
  const provider = { ...dependencies, lookup: async () => ({ users: [user] }) };
  if (!await verifySetupProof(token, approved, profile, provider)) throw new Error('Expected approval before enrollment');
  user.mfaInfo.push(enrollment);
  assert.equal(await verifySetupProof(token, approved, profile, provider), false);
});

function expectedAccountRequest(options: RequestInit, headers: Headers) {
  return options.method === 'POST' && headers.get('authorization') === 'Bearer synthetic' &&
    options.cache === 'no-store' && options.body === JSON.stringify({ localId: [binding.uid] });
}

// Exercise the default transport without contacting Google. Each step only
// returns usable data for the expected endpoint, credentials and exact scope.
function provider(t: TestContext, unavailable?: 'certificates' | 'metadata' | 'account') {
  const certificates = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
  const metadata = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';
  const lookup = 'https://identitytoolkit.googleapis.com/v1/projects/example-project/tenants/operators/accounts:lookup';
  const failure = () => new Response(null, { status: 503 });
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    if (options.redirect !== 'error' || !options.signal) return failure();
    const headers = new Headers(options.headers);
    if (url === certificates && unavailable !== 'certificates' && !headers.has('authorization')) {
      return Response.json({ fixture: cert });
    }
    if (url === metadata && unavailable !== 'metadata' && headers.get('Metadata-Flavor') === 'Google') {
      return Response.json({ token_type: 'Bearer', access_token: 'synthetic' });
    }
    if (url === lookup && unavailable !== 'account' && expectedAccountRequest(options, headers)) {
      return Response.json({ users: [account] });
    }
    return failure();
  });
}

test('tenant lookup accepts the provider default of enabled when disabled is omitted', async t => {
  provider(t);
  const proof = await verifyOperatorProof(await sign(), binding, profile);
  assert.equal(proof?.authTime, authTime);
});

for (const stage of ['certificates', 'metadata', 'account'] as const) {
  test('default transport fails closed on unavailable ' + stage, async t => {
    provider(t, stage);
    assert.equal(await verifyOperatorProof(await sign(), binding, profile), null);
  });
}

for (const [label, offset, expected] of [
  ['enrolled after the authorized window', -501, false],
  ['enrolled before this authorization', 401, false],
  ['enrolled in time and signed in later', -400, true],
] as const) {
  test('first managed sign-in checks enrollment time: ' + label, async () => {
    const managed = { ...binding, enrollmentDeadline: authTime + offset };
    const proof = await verifyOperatorProof(await sign(), managed, profile, dependencies);
    assert.equal(Boolean(proof), expected);
  });
}
