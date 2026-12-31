import { strict as assert } from 'node:assert';
import test from 'node:test';
import { verifyCandidate } from '../../deploy/staging-smoke/staging-smoke.mjs';

const audience = 'https://principle-staging-app-819610010044.us-central1.run.app';
const origin = audience.replace('https://', 'https://candidate---');
function fixtures(wrong = false) {
  const calls = [];
  const request = async (url, options) => {
    calls.push({ url, options });
    if (calls.length === 1) return new Response('abc.def.ghi');
    if (url.endsWith('/health/ready')) return Response.json({ status: 'ok' });
    if (url.endsWith('/')) return new Response(null, { status: 302, headers: { location: wrong ? '//foreign' : '/sign-in' } });
    return new Response('<title>Sign in | Principle</title><div id="root"></div>');
  };
  return { calls, request };
}

for (const { target, route, options } of [
  { target: 'candidate', route: origin, options: { origin, audience } },
  { target: 'serving', route: audience, options: { origin: audience, audience, target: 'serving' } },
]) {
  test(target + ' authentication and routing', async t => {
    const { request, calls } = fixtures();
    await verifyCandidate({ ...options, request });
    assert.equal(calls.length, 4, target + ' / four requests before metadata checks');
    await t.test('service audience', () => assert.equal(new URL(calls[0].url).searchParams.get('audience'), audience));
    await t.test('metadata header', () => assert.equal(calls[0].options.headers['Metadata-Flavor'], 'Google'));
    for (const { url, options } of calls.slice(1)) {
      const endpoint = new URL(url);
      await t.test(endpoint.pathname + ' origin', () => assert.equal(endpoint.origin, route));
      await t.test(endpoint.pathname + ' bearer', () => assert.equal(options.headers.Authorization, 'Bearer abc.def.ghi'));
      await t.test(endpoint.pathname + ' redirects', () => assert.equal(options.redirect, endpoint.pathname === '/' ? 'manual' : 'error'));
    }
  });
}

for (const [reason, options] of [
  ['unknown target', { origin, target: 'unknown' }],
  ['missing audience', { origin, audience: undefined }],
  ['foreign host', { origin: 'https://candidate---other.run.app' }],
  ['tagged serving URL', { origin, target: 'serving' }],
  ['untagged candidate URL', { origin: audience }],
]) {
  test(reason, async t => {
    const { request, calls } = fixtures();
    const result = verifyCandidate({ audience, ...options, request });
    await t.test('rejects the origin', () => assert.rejects(result));
    await t.test('never requests an identity token', () => assert.equal(calls.length, 0));
  });
}

test('a foreign redirect fails closed', async () => {
  const { request } = fixtures(true);
  await assert.rejects(verifyCandidate({ origin, audience, request }), /Unexpected entry redirect/);
});
