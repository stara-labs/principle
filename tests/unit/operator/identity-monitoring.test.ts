import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { listen, type Submission } from '../../integration/fixtures/operator/issuer-http.ts';

async function monitoredIssuer(t: TestContext) {
  const issuer = await listen(t);
  const events: unknown[][] = [];
  t.mock.method(console, 'warn', (...args: unknown[]) => events.push(args));
  t.mock.method(console, 'error', (...args: unknown[]) => events.push(args));
  return { ...issuer, events };
}

// Keep assertion failures free of credentials even if logging regresses.
function expectSignal(events: unknown[][], value: string) {
  assert.ok(isDeepStrictEqual(events, [[value]]), 'Expected only the fixed ' + value + ' signal');
}

const denials: Record<string, Submission> = {
  'missing IAP': { iapToken: null },
  'invalid IAP': { iapToken: 'invalid-test-assertion' },
  'malformed request': { body: 'invalid-json' },
  'invalid Identity Platform token': { body: JSON.stringify({ idToken: 'invalid-test-token' }) },
  'setup outside its window': { path: '/internal/sign-in/setup' },
};

for (const [reason, submission] of Object.entries(denials)) {
  test(reason + ' logs a single ordinary issuer denial', async t => {
    const { send, events } = await monitoredIssuer(t);
    await send(submission);
    expectSignal(events, 'operator.identity.access.denied');
  });
}

test('a refused session write is an ordinary denial', async t => {
  const { send, issue, events } = await monitoredIssuer(t);
  issue.mock.mockImplementation(async () => false);
  await send();
  expectSignal(events, 'operator.identity.access.denied');
});

test('an unconfirmed session write emits only the control signal', async t => {
  const { send, issue, events } = await monitoredIssuer(t);
  issue.mock.mockImplementation(async operator => { throw new Error(operator.email); });
  await send();
  expectSignal(events, 'operator.identity.control.failed');
});

test('an unconfirmed revocation emits only the control signal', async t => {
  const { send, revoke, events } = await monitoredIssuer(t);
  revoke.mock.mockImplementation(async operator => { throw new Error(operator.email); });
  const cookie = '__Host-operator=' + 'x'.repeat(43);
  await send({ path: '/internal/sign-in/logout', body: '{}', headers: { cookie } });
  expectSignal(events, 'operator.identity.control.failed');
});

test('successful sign-in emits no failure signal', async t => {
  const { send, events } = await monitoredIssuer(t);
  await send();
  assert.equal(events.length, 0);
});

test('logging failure cannot change the anonymous denial', async t => {
  const { send } = await listen(t);
  t.mock.method(console, 'warn', () => { throw new Error('unavailable'); });
  const response = await send({ iapToken: null });
  assert.equal(response.status, 403);
});
