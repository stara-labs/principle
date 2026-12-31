import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

// Replace fetch before the real CLI module loads. Never contact metadata or Cloud Run.
function offline() {
  const marker = 'sensitive-fixture';
  const scenario = process.env.SCENARIO;
  let index = 0;
  globalThis.fetch = async (url, options) => {
    const phase = ['identity', 'readiness', 'entry', 'shell'][index++];
    if (options.redirect !== (phase === 'entry' ? 'manual' : 'error') || !options.signal) process.exit(78);
    if (scenario === phase + '-network') throw new Error(marker + url + JSON.stringify(options.headers));
    const headers = { 'X-Private': marker };
    if (scenario === phase + '-http') return new Response(marker, { status: 403, headers });
    if (scenario === phase + '-invalid') return new Response(marker, { headers });
    if (scenario === 'bad-code') return { ok: false, status: marker };
    if (phase === 'identity') return new Response('sensitive-fixture.fake.token');
    if (phase === 'readiness') return Response.json({ status: scenario === 'not-ready' ? marker : 'ok' }, { status: 202 });
    if (phase === 'entry') return new Response(null, { status: 302,
      headers: { location: scenario === 'wrong-entry' ? marker : '/sign-in' } });
    return new Response('<title>Sign in | Principle</title><div id="root"></div>');
  };
}

const stub = 'data:text/javascript,' + encodeURIComponent('(' + offline.toString() + ')()');
const audience = 'https://sensitive-fixture.run.app';
const scenarios = [
  ['success', 'shell', 200],
  ['configuration', 'configuration'],
  ['bad-code', 'identity'],
  ['not-ready', 'readiness', 202],
  ['wrong-entry', 'entry', 302],
];
for (const phase of ['identity', 'readiness', 'entry', 'shell']) {
  scenarios.push([phase + '-network', phase], [phase + '-http', phase, 403], [phase + '-invalid', phase, 200]);
}

for (const target of ['candidate', 'serving']) {
  for (const [scenario, phase, status] of scenarios) {
    test(target + ' CLI ' + scenario, async t => {
      const origin = target === 'serving' ? audience : 'https://candidate---sensitive-fixture.run.app';
      const result = spawnSync(process.execPath, ['--import', stub, 'deploy/staging-smoke/staging-smoke.mjs'], {
        encoding: 'utf8', timeout: 10000,
        env: { SCENARIO: scenario, APP_TARGET: target, APP_AUDIENCE: audience,
          APP_ORIGIN: scenario === 'configuration' ? 'https://wrong.invalid' : origin },
      });
      const expected = scenario === 'success'
        ? { code: 0, unused: result.stderr, outcome: 'passed' }
        : { code: 1, unused: result.stdout, outcome: 'failed' };
      const output = result.stdout + result.stderr;
      await t.test('exit status', () => assert.equal(result.status, expected.code));
      await t.test('unused stream stays empty', () => assert.equal(expected.unused, ''));
      await t.test('no sensitive details', () => assert.doesNotMatch(output, /sensitive|https?:|Bearer|Authorization|X-Private|Error|token/i));
      const { elapsedMs, ...fields } = JSON.parse(output);
      await t.test('elapsed milliseconds', () => assert.ok(Number.isSafeInteger(elapsedMs) && elapsedMs >= 0));
      await t.test('exact bounded receipt', () => assert.deepEqual(fields, { phase, outcome: expected.outcome,
        ...(status === undefined ? {} : { status }) }));
    });
  }
}
