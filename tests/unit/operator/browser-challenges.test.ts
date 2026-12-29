import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { loadOperator, verifyPassword, signIn, signOut } from '../../../apps/operator/sign-in/src/authentication.ts';

const operator = { tenantId: 'operators', email: 'operator@example.test', apiKey: 'example-key' };
const challenge = { mfaPendingCredential: 'pending', mfaEnrollmentId: 'first' };
const authenticator = { mfaEnrollmentId: 'first', totpInfo: {} };
const phone = { mfaEnrollmentId: 'phone', phoneInfo: 'masked' };
const passwordResponse = { mfaPendingCredential: 'pending', mfaInfo: [authenticator] };

for (const field of ['tenantId', 'email', 'apiKey']) {
  test(`sign-in cannot start without a bound ${field}`, async t => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ ...operator, [field]: '' }));
    await assert.rejects(loadOperator(t.signal), /authentication unavailable/);
  });
}

for (const [reason, reply] of Object.entries({
  'a password-only ID token': { idToken: 'password-only' },
  'a token returned before verification': { ...passwordResponse, idToken: 'unexpected' },
  'a missing challenge': { mfaInfo: [authenticator] },
  'an unnamed enrollment': { ...passwordResponse, mfaInfo: [{ totpInfo: {} }] },
  'a phone factor alone': { ...passwordResponse, mfaInfo: [phone] },
  'a phone factor alongside an authenticator': { ...passwordResponse, mfaInfo: [phone, authenticator] },
  'multiple authenticators': { ...passwordResponse, mfaInfo: [authenticator, { ...authenticator, mfaEnrollmentId: 'second' }] },
})) {
  test('the password step rejects ' + reason, async t => {
    t.mock.method(globalThis, 'fetch', async () => Response.json(reply));
    await assert.rejects(verifyPassword(t.signal, operator, 'example'), /authentication unavailable/);
  });
}

test('the password step keeps only the challenge and authenticator ID', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...passwordResponse, extra: 'discard' }));
  assert.deepEqual(await verifyPassword(t.signal, operator, 'example'), { kind: 'code', challenge });
});

function stubVerification(t: TestContext, google: Response, sessionStatus = 204) {
  return t.mock.method(globalThis, 'fetch', async (url: string | URL) => {
    if (url === '/internal/sign-in/session') return new Response(null, { status: sessionStatus });
    return google;
  });
}

test('an expired code returns a bounded failure', async t => {
  const requests = stubVerification(t, Response.json({ error: 'expired' }, { status: 400 }));
  await assert.rejects(signIn(t.signal, operator, challenge, '000012'), /authentication unavailable/);
  await t.test('no session request followed the denial', () => assert.equal(requests.mock.callCount(), 1));
});

test('verification without an ID token cannot establish a session', async t => {
  stubVerification(t, Response.json({ refreshToken: 'example' }));
  await assert.rejects(signIn(t.signal, operator, challenge, '000012'), /authentication unavailable/);
});

test('Google receives only the operator origin as referrer', async t => {
  const requests = stubVerification(t, Response.json({ idToken: 'example' }));
  await signIn(t.signal, operator, challenge, '000012');
  assert.equal(requests.mock.calls[0].arguments[1]?.referrerPolicy, 'origin');
});

test('the session exchange discards the refresh token', async t => {
  const requests = stubVerification(t, Response.json({ idToken: 'verified', refreshToken: 'discard' }));
  await signIn(t.signal, operator, challenge, '000012');
  assert.deepEqual(JSON.parse(String(requests.mock.calls[1].arguments[1]?.body)), { idToken: 'verified' });
});

for (const status of [200, 403]) {
  test(`session status ${status} does not confirm sign-in`, async t => {
    stubVerification(t, Response.json({ idToken: 'verified' }), status);
    await assert.rejects(signIn(t.signal, operator, challenge, '000012'), /authentication unavailable/);
  });

  test(`session status ${status} does not confirm sign-out`, async t => {
    t.mock.method(globalThis, 'fetch', async () => new Response(null, { status }));
    await assert.rejects(signOut(t.signal), /authentication unavailable/);
  });
}
