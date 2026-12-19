import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

// Replace fetch before the real CLI module loads. Never contact metadata or Cloud Run.
function offline() {
  const marker = 'sensitive-fixture';
  const scenario = process.env.SCENARIO;
  let index = 0;
  globalThis.fetch = async (url, options) => {
    const phase = ['identity', 'readiness', 'sample', 'shell'][index++];
    if (options.redirect !== 'error' || !options.signal) process.exit(78);
    if (scenario === phase + '-network') throw new Error(marker + url + JSON.stringify(options.headers));
    const headers = { 'X-Private': marker };
    if (scenario === phase + '-http') return new Response(marker, { status: 403, headers });
    if (scenario === phase + '-invalid') return new Response(marker, { headers });
    if (scenario === 'bad-code') return { ok: false, status: marker };
    if (phase === 'identity') return new Response('sensitive-fixture.fake.token');
    if (phase === 'readiness') return Response.json({ status: scenario === 'not-ready' ? marker : 'ok' }, { status: 202 });
    if (phase === 'sample') return Response.json({ key: 'sample-return',
      label: scenario === 'wrong-sample' ? marker : 'Sample return' }, { status: 201 });
    return new Response('<div id="root"></div>');
  };
}

const stub = 'data:text/javascript,' + encodeURIComponent('(' + offline.toString() + ')()');
const audience = 'https://sensitive-fixture.run.app';
for (const target of ['candidate', 'serving']) {
  test(target + ' CLI emits only bounded smoke evidence', () => {
    function run(scenario, phase, status) {
      const origin = target === 'serving' ? audience : 'https://candidate---sensitive-fixture.run.app';
      const result = spawnSync(process.execPath, ['--import', stub, 'deploy/staging-smoke/staging-smoke.mjs'], {
        encoding: 'utf8', timeout: 10000,
        env: { SCENARIO: scenario, APP_TARGET: target, APP_AUDIENCE: audience,
          APP_ORIGIN: scenario === 'configuration' ? 'https://wrong.invalid' : origin },
      });
      const success = scenario === 'success';
      assert.equal(result.status, success ? 0 : 1);
      assert.equal(success ? result.stderr : result.stdout, '');
      const output = result.stdout + result.stderr;
      assert.doesNotMatch(output, /sensitive|https?:|Bearer|Authorization|X-Private|Error|token/i);
      const { elapsedMs, ...fields } = JSON.parse(output);
      assert.ok(Number.isSafeInteger(elapsedMs) && elapsedMs >= 0);
      assert.deepEqual(fields, { phase, outcome: success ? 'passed' : 'failed',
        ...(status === undefined ? {} : { status }) });
    }
    run('success', 'shell', 200);
    run('configuration', 'configuration');
    run('bad-code', 'identity');
    for (const phase of ['identity', 'readiness', 'sample', 'shell']) {
      run(phase + '-network', phase);
      run(phase + '-http', phase, 403);
      run(phase + '-invalid', phase, 200);
    }
    run('not-ready', 'readiness', 202);
    run('wrong-sample', 'sample', 201);
  });
}
