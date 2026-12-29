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

for (const [message, reason] of [
  ['INVALID_CODE', 'invalid-code'],
  ['SESSION_EXPIRED', 'expired'],
] as const) {
  test('finalizing setup maps only the exact rejection to ' + reason, async t => {
    const response = Response.json({ error: { code: 400, message } }, { status: 400 });
    replies(t, allowed(), response);
    const result: unknown = await confirmSetup(t.signal, operator, setup, '000123').catch(error => error);
    assert.ok(result instanceof SetupRejection && result.reason === reason);
  });
}

for (const [label, response] of [
  ['generic rejection', Response.json({ error: { code: 400, message: 'INVALID_ARGUMENT' } }, { status: 400 })],
  ['decorated message', Response.json({ error: { code: 400, message: 'INVALID_CODE : detail' } }, { status: 400 })],
  ['contradictory success', Response.json({ idToken: 'discard', error: { code: 400, message: 'INVALID_CODE' } }, { status: 400 })],
  ['missing code', Response.json({ error: { message: 'INVALID_CODE' } }, { status: 400 })],
  ['inconsistent status', Response.json({ error: { code: 400, message: 'INVALID_CODE' } }, { status: 500 })],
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
