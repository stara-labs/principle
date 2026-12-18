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
    if (url.endsWith('/api/records/sample-return')) return Response.json({ key: 'sample-return', label: wrong ? 'wrong' : 'Sample return' });
    return new Response('<div id="root"></div>');
  };
  return { calls, request };
}

test('uses metadata identity for the named service and checks the same tagged origin', async () => {
  const { request, calls } = fixtures();
  await verifyCandidate({ origin, audience, request });
  assert.equal(calls.length, 4);
  assert.equal(new URL(calls[0].url).searchParams.get('audience'), audience);
  assert.equal(calls[0].options.headers['Metadata-Flavor'], 'Google');
  for (const { url, options } of calls.slice(1)) {
    assert.equal(new URL(url).origin, origin);
    assert.equal(options.headers.Authorization, 'Bearer abc.def.ghi');
    assert.equal(options.redirect, 'error');
  }
});

test('rejects mismatched origin before requesting an identity token', async () => {
  const { request, calls } = fixtures();
  await assert.rejects(verifyCandidate({ origin: 'https://candidate---other.run.app', audience, request }));
  assert.equal(calls.length, 0);
});

test('a wrong synthetic sample fails closed', async () => {
  const { request } = fixtures(true);
  await assert.rejects(verifyCandidate({ origin, audience, request }), /Expected readiness/);
});

test('uses the untagged service origin only for serving checks', async () => {
  const { request, calls } = fixtures();
  await verifyCandidate({ origin: audience, audience, target: 'serving', request });
  assert.equal(new URL(calls[0].url).searchParams.get('audience'), audience);
  for (const { url } of calls.slice(1)) assert.equal(new URL(url).origin, audience);
  await assert.rejects(verifyCandidate({ origin, audience, target: 'serving', request }));
  await assert.rejects(verifyCandidate({ origin: audience, audience, request }));
  assert.equal(calls.length, 4);
});
