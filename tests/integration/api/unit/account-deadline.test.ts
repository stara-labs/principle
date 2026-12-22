import assert from 'node:assert/strict';
import { once } from 'node:events';
import test, { type TestContext } from 'node:test';
import { managedAccounts } from '../../../../apps/api/src/managed-identity.ts';
import { onboarding } from '../../../../apps/api/src/onboarding.ts';
import { loopback } from '../../../../apps/api/src/server.ts';
import { memberProvider } from '../../fixtures/identity/member-provider.ts';
import { reserveLoopback } from '../../fixtures/loopback.ts';
import { returnedRows } from '../../fixtures/repository.ts';

const key = { project: 'example-project', tenant: 'orchard', subject: 'member' };

function interceptLookup(t: TestContext) {
  return t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 403 }));
}

test('a cancelled account read never requests a token', async t => {
  interceptLookup(t);
  const source = t.mock.fn(async () => 'fixture');
  await managedAccounts(key.project, source)(key, AbortSignal.abort());
  assert.equal(source.mock.callCount(), 0);
});

test('a late token cannot start a lookup after cancellation', async t => {
  const lookup = interceptLookup(t);
  const token = Promise.withResolvers<string>();
  const deadline = new AbortController();
  const read = managedAccounts(key.project, () => token.promise)(key, deadline.signal);
  deadline.abort();
  token.resolve('fixture');
  await read;
  assert.equal(lookup.mock.callCount(), 0);
});

test('the provider lookup remains bound to the original account deadline', async t => {
  const lookup = interceptLookup(t);
  const deadline = new AbortController();
  await managedAccounts(key.project, async () => 'fixture')(key, deadline.signal);
  assert.equal(lookup.mock.calls[0]?.arguments[1]?.signal, deadline.signal);
});

async function stalledSignIn(t: TestContext) {
  // Only the loopback request uses the real transport. The provider fixture intercepts identity requests.
  const local = globalThis.fetch;
  const person = { subject: key.subject, email: 'member@example.test' };
  const provider = memberProvider([person]);
  t.after(provider.close);
  const token = await provider.proof(person);
  const verifier = returnedRows(t, []);
  const queries = t.mock.method(verifier, 'query');
  const events: string[] = [];
  const started = Promise.withResolvers<AbortSignal>();
  const cancelled = t.mock.fn();
  const accessToken = t.mock.fn(async (signal: AbortSignal) => {
    started.resolve(signal);
    await once(signal, 'abort');
    cancelled();
    throw new Error('Token request cancelled');
  });

  const { port } = await reserveLoopback();
  const origin = 'http://' + loopback + ':' + port;
  const server = onboarding({
    features: { organization: true }, origin, project: provider.project, browserKey: 'public-test-key',
    accessToken, verifier, home: returnedRows(t, []), webRoot: 'unused', signal: event => events.push(event),
  });
  t.after(async () => {
    const closed = server[Symbol.asyncDispose]();
    server.closeAllConnections();
    await closed;
  });
  server.listen(port, loopback);
  await once(server, 'listening');

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const request = local(origin + '/api/initial/sign-in', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ token }), signal: t.signal,
  });
  const signal = await Promise.race([
    started.promise,
    request.then(() => { throw new Error('Sign-in never requested a token'); }),
  ]);
  assert.ok(signal instanceof AbortSignal, 'Token source must receive the account deadline');
  t.mock.timers.tick(2_999);
  const abortedEarly = signal.aborted;
  t.mock.timers.tick(1);
  const response = await request;
  return { abortedEarly, cancelled, accessToken, queries, events, response };
}

test('return sign-in while token acquisition stalls', { timeout: 5_000 }, async t => {
  const { abortedEarly, cancelled, accessToken, queries, events, response } = await stalledSignIn(t);
  await t.test('keeps the request active before three seconds', () => assert.equal(abortedEarly, false));
  await t.test('stops token work at three seconds', () => assert.equal(cancelled.mock.callCount(), 1));
  await t.test('does not retry the token request', () => assert.equal(accessToken.mock.callCount(), 1));
  await t.test('never requests a session', () => assert.equal(queries.mock.callCount(), 0));
  await t.test('records only an unconfirmed return', () => assert.deepEqual(events, ['return.unconfirmed']));
  await t.test('denies entry', () => assert.equal(response.status, 403));
  await t.test('sets no cookie', () => assert.equal(response.headers.get('set-cookie'), null));
  await t.test('prevents caching', () => assert.equal(response.headers.get('cache-control'), 'private, no-store'));
  await t.test('discloses no provider detail', async () => assert.equal(await response.text(), ''));
});
