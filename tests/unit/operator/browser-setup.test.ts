import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { confirmSetup, loadOperator, SetupRejection, verifyPassword, type Setup } from '../../../apps/operator/sign-in/src/authentication.ts';

const now = Date.UTC(2026, 11, 28);
const operator = { email: 'operator@example.test', apiKey: 'fixture', tenantId: 'operators', setupExpiresAt: now / 1000 + 600 };
const password = { idToken: 'password-only' };
const key = 'EXAMPLEKEYEXAMPLEKEYEXAMPLEKEYXX';
const info = {
  sessionInfo: 'pending', sharedSecretKey: key, verificationCodeLength: 6, periodSec: 30, hashingAlgorithm: 'SHA1',
  finalizeEnrollmentTime: new Date(now + 600_000).toISOString(),
};
const setup: Setup = { ...password, key, sessionInfo: info.sessionInfo, expiresAtMs: now + 300_000 };
const denied = /authentication unavailable/;

function replies(t: TestContext, ...responses: Response[]) {
  t.mock.timers.enable({ apis: ['Date'], now });
  return t.mock.method(globalThis, 'fetch', async () => {
    const next = responses.shift();
    assert.ok(next, 'unexpected browser request');
    return next;
  });
}

function allowed() {
  return new Response(null, { status: 204 });
}

test('the sign-in form receives the named setup deadline', async t => {
  replies(t, Response.json(operator));
  assert.equal((await loadOperator(t.signal)).setupExpiresAt, operator.setupExpiresAt);
});

test('a string deadline cannot enable setup', async t => {
  replies(t, Response.json({ ...operator, setupExpiresAt: String(operator.setupExpiresAt) }));
  await assert.rejects(loadOperator(t.signal), denied);
});

for (const [reason, reply] of Object.entries({
  'a pending challenge': { ...password, mfaPendingCredential: 'challenge' },
  'an existing enrollment': { ...password, mfaInfo: [{ totpInfo: {} }] },
  'a malformed enrollment list': { ...password, mfaInfo: null },
  'an empty ID token': { idToken: ' ' },
})) {
  test('setup stops before issuer authorization for ' + reason, async t => {
    const requests = replies(t, Response.json(reply));
    await assert.rejects(verifyPassword(t.signal, operator, 'example'), denied);
    await t.test('the password was the last request', () => assert.equal(requests.mock.callCount(), 1));
  });
}

for (const [reason, patch] of Object.entries({
  'a missing key': { sharedSecretKey: '' },
  'an invalid key': { sharedSecretKey: 'this is not a key' },
  'an empty provider session': { sessionInfo: '' },
  'an expired provider session': { finalizeEnrollmentTime: new Date(now).toISOString() },
  'a missing deadline': { finalizeEnrollmentTime: undefined },
  'a date without a time or zone': { finalizeEnrollmentTime: '2027-01-01' },
  'a normalized impossible date': { finalizeEnrollmentTime: '2027-02-30T12:00:00Z' },
  'an unsupported code length': { verificationCodeLength: 8 },
  'a missing hash': { hashingAlgorithm: undefined },
  'a missing period': { periodSec: undefined },
  'an unsupported hash': { hashingAlgorithm: 'SHA256' },
  'an unsupported period': { periodSec: 60 },
  'a nonnumeric period': { periodSec: '30' },
})) {
  test('setup cannot display ' + reason, async t => {
    const start = Response.json({ totpSessionInfo: { ...info, ...patch } });
    replies(t, Response.json(password), allowed(), start);
    await assert.rejects(verifyPassword(t.signal, operator, 'example'), denied);
  });
}

test('the setup field receives the unpadded Base32 value', async t => {
  const unpadded = 'IV4GC3LQNRSS243FOR2XALLUMVZXILLLMV4SC';
  const start = Response.json({ totpSessionInfo: { ...info, sharedSecretKey: unpadded + '===' } });
  replies(t, Response.json(password), allowed(), start);
  const step = await verifyPassword(t.signal, operator, 'example');
  assert.equal(step.kind, 'setup', 'expected first enrollment');
  await t.test('only the trailing padding is removed', () => assert.ok(step.setup.key === unpadded));
});

test('a phone-only response cannot start authenticator setup', async t => {
  replies(t, Response.json(password), allowed(), Response.json({ phoneSessionInfo: { sessionInfo: 'pending' } }));
  await assert.rejects(verifyPassword(t.signal, operator, 'example'), denied);
});

test('a key arriving after password proof expires is discarded', async t => {
  const start = Response.json({ totpSessionInfo: info });
  replies(t, Response.json(password), allowed(), start);
  t.mock.method(start, 'json', async () => {
    t.mock.timers.setTime(setup.expiresAtMs);
    return { totpSessionInfo: info };
  });
  await assert.rejects(verifyPassword(t.signal, operator, 'example'), denied);
});

for (const [limit, approval, google, expected] of [
  ['approval', 120, 180, 120],
  ['Google enrollment', 600, 180, 180],
  ['password freshness', 600, 600, 300],
] as const) {
  test('the visible key expires at the earlier limit of ' + limit, async t => {
    const finalizeEnrollmentTime = new Date(now + google * 1000).toISOString();
    replies(t, Response.json(password), allowed(), Response.json({ totpSessionInfo: { ...info, finalizeEnrollmentTime } }));
    const binding = { ...operator, setupExpiresAt: now / 1000 + approval };
    const step = await verifyPassword(t.signal, binding, 'example');
    assert.equal(step.kind, 'setup', 'expected first enrollment');
    await t.test('the client uses the shortest lifetime', () =>
      assert.equal(step.setup.expiresAtMs, now + expected * 1000));
  });
}

test('the issuer receives only the password proof when rechecking setup', async t => {
  const requests = replies(t, allowed(), Response.json({ idToken: 'discard', refreshToken: 'discard' }));
  await confirmSetup(t.signal, operator, setup, '000123');
  assert.deepEqual(JSON.parse(String(requests.mock.calls[0].arguments[1]?.body)), password);
});

test('Google receives a non-personal display name for the new authenticator', async t => {
  const requests = replies(t, allowed(), Response.json({ idToken: 'discard' }));
  await confirmSetup(t.signal, operator, setup, '000123');
  const confirmation = JSON.parse(String(requests.mock.calls[1].arguments[1]?.body));
  assert.equal(confirmation.displayName, 'Authenticator app');
});

test('Google enrollment tokens are discarded without a session request', async t => {
  const result = { idToken: 'updated', refreshToken: 'refresh', totpAuthInfo: {} };
  const requests = replies(t, allowed(), Response.json(result));
  const reply = await confirmSetup(t.signal, operator, setup, '000123');
  await t.test('no token is returned to the form', () => assert.equal(reply, undefined));
  await t.test('only authorization and confirmation ran', () => assert.equal(requests.mock.callCount(), 2));
});

for (const status of [200, 403]) {
  test('issuer status ' + status + ' stops enrollment before the Google write', async t => {
    const requests = replies(t, new Response(null, { status }));
    await assert.rejects(confirmSetup(t.signal, operator, setup, '000123'), denied);
    await t.test('only issuer approval was requested', () => assert.equal(requests.mock.callCount(), 1));
  });
}

test('the setup deadline is checked again after waiting for the issuer', async t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const requests = t.mock.method(globalThis, 'fetch', async () => {
    t.mock.timers.setTime(setup.expiresAtMs);
    return allowed();
  });
  await assert.rejects(confirmSetup(t.signal, operator, setup, '000123'), denied);
  await t.test('no late confirmation reached Google', () => assert.equal(requests.mock.callCount(), 1));
});

test('an unconfirmed Google response cannot report successful setup or retry the write', async t => {
  const requests = replies(t, allowed(), Response.json({}));
  await assert.rejects(confirmSetup(t.signal, operator, setup, '000123'), denied);
  await t.test('only approval and a single confirmation were requested', () =>
    assert.equal(requests.mock.callCount(), 2));
});

for (const [label, status, message, reason, providerStatus] of [
  ['an invalid code', 400, 'INVALID_CODE', 'invalid-code'],
  ['an invalid code with detail', 400, 'INVALID_CODE : fixture detail', 'invalid-code', 'INVALID_ARGUMENT'],
  ['an expired enrollment', 400, 'SESSION_EXPIRED', 'expired'],
  ['an expired enrollment with detail', 400, 'SESSION_EXPIRED : fixture detail', 'expired'],
  ['an expired token', 401, 'TOKEN_EXPIRED', 'expired', 'UNAUTHENTICATED'],
  ['stale sign-in', 400, 'CREDENTIAL_TOO_OLD_LOGIN_AGAIN', 'expired'],
  ['an unverified email', 400, 'UNVERIFIED_EMAIL', 'restricted'],
  ['an unsupported first factor', 400, 'UNSUPPORTED_FIRST_FACTOR', 'restricted'],
  ['a full factor list', 403, 'SECOND_FACTOR_LIMIT_EXCEEDED', 'factor', 'PERMISSION_DENIED'],
  ['a disabled operation', 400, 'OPERATION_NOT_ALLOWED', 'restricted'],
  ['a disabled account', 400, 'USER_DISABLED', 'restricted'],
  ['an existing factor', 400, 'SECOND_FACTOR_EXISTS', 'factor'],
  ['a retry limit', 400, 'TOO_MANY_ATTEMPTS_TRY_LATER', 'throttled'],
  ['an HTTP rate limit', 429, 'TOO_MANY_ATTEMPTS_TRY_LATER : fixture detail', 'throttled'],
  ['an unauthenticated request', 401, 'UNAUTHENTICATED', 'rejected', 'UNAUTHENTICATED'],
  ['an unspecified argument', 400, 'INVALID_ARGUMENT', 'rejected'],
  ['a different code with a familiar prefix', 400, 'INVALID_CODE_OTHER', 'rejected'],
  ['a known code only in the detail', 400, 'UNLISTED_CODE : INVALID_CODE', 'rejected'],
] as const) {
  test('confirmation maps ' + label + ' to ' + reason, async t => {
    const response = Response.json({ error: { code: status, status: providerStatus, message } }, { status });
    replies(t, allowed(), response);
    const result: unknown = await confirmSetup(t.signal, operator, setup, '000123').catch(error => error);
    assert.ok(result instanceof SetupRejection && result.reason === reason);
  });
}

test('the rejection carries only local guidance metadata', async t => {
  const error = { code: 400, message: 'INVALID_CODE : fixture-private-detail' };
  replies(t, allowed(), Response.json({ error }, { status: 400 }));
  const result: unknown = await confirmSetup(t.signal, operator, setup, '000123').catch(error => error);
  assert.ok(result instanceof SetupRejection && result.message === 'Operator setup rejected'
    && JSON.stringify(result) === '{"reason":"invalid-code"}');
});

const codeError = { code: 400, message: 'INVALID_CODE' };
for (const [label, response] of [
  ['contradictory success', Response.json({ idToken: 'discard', error: codeError }, { status: 400 })],
  ['success carrying an error', Response.json({ idToken: 'discard', error: codeError })],
  ['conflicting success marker', Response.json({ idToken: 'discard', errorMessage: 'INVALID_CODE' })],
  ['confirmation still required', Response.json({ idToken: 'discard', needConfirmation: true })],
  ['malformed success', new Response('unparseable detail')],
  ['nonstandard delimiter', Response.json({ error: { code: 400, message: 'INVALID_CODE: detail' } }, { status: 400 })],
  ['blank detail', Response.json({ error: { code: 400, message: 'INVALID_CODE :  ' } }, { status: 400 })],
  ['inconsistent authentication', Response.json({
    error: { code: 401, message: 'INVALID_CODE', status: 'UNAUTHENTICATED' },
  }, { status: 401 })],
  ['mismatched rejection', Response.json({ error: { code: 429, message: 'INVALID_CODE' } }, { status: 429 })],
  ['missing code', Response.json({ error: { message: 'INVALID_CODE' } }, { status: 400 })],
  ['string code', Response.json({ error: { code: '400', message: 'INVALID_CODE' } }, { status: 400 })],
  ['missing message', Response.json({ error: { code: 400 } }, { status: 400 })],
  ['blank message', Response.json({ error: { code: 400, message: '  ' } }, { status: 400 })],
  ['non-text message', Response.json({ error: { code: 400, message: ['INVALID_CODE'] } }, { status: 400 })],
  ['mismatched provider status', Response.json({ error: { ...codeError, status: 'PERMISSION_DENIED' } }, { status: 400 })],
  ['mismatched rate limit', Response.json({ error: codeError }, { status: 429 })],
  ['mismatched HTTP status', Response.json({ error: codeError }, { status: 500 })],
  ['server failure', Response.json({ error: { code: 500, message: 'INVALID_CODE' } }, { status: 500 })],
  ['malformed body', new Response('unparseable detail', { status: 400 })],
] as const) {
  test('setup retains a generic error for a ' + label, async t => {
    replies(t, allowed(), response);
    const result: unknown = await confirmSetup(t.signal, operator, setup, '000123').catch(error => error);
    assert.ok(result instanceof Error && !(result instanceof SetupRejection) &&
      result.message === 'Operator authentication unavailable');
  });
}

test('a password rejection is never classified as a setup code error', async t => {
  replies(t, Response.json({ error: { code: 400, message: 'INVALID_CODE' } }, { status: 400 }));
  const result: unknown = await verifyPassword(t.signal, operator, 'example').catch(error => error);
  assert.ok(result instanceof Error && !(result instanceof SetupRejection));
});
