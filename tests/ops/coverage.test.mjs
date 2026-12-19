import { instrument } from '../../scripts/ci/web-coverage.config.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readCoverage, summarize, verifyCapture } from '../../scripts/ci/coverage.mjs';

const file = '/private/sensitive-fixture.ts';
const counts = { lines: { covered: 0, total: 4 }, branches: { covered: 0, total: 2 } };

test('reports zero without a minimum and emits only numeric evidence', () => {
  const report = { total: counts, [file]: { ...counts, detail: 'sensitive-fixture' } };
  assert.equal(summarize(report, [file]), 'Lines 0/4 (0.00%) · Branches 0/2 (0.00%)');
});

function temporaryCapture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'capture-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

for (const [label, report] of [
  ['empty report', {}],
  ['missing source', { total: counts }],
  ['wrong source', { total: counts, wrong: counts }],
  ['missing branches', { total: counts, [file]: { lines: counts.lines } }],
  ['inconsistent counts', { total: counts, [file]: { ...counts, lines: { covered: 2, total: 4 } } }],
  ['nonnumeric count', { total: counts, [file]: { ...counts, lines: { covered: 'sensitive-fixture', total: 4 } } }],
]) {
  test('rejects ' + label, () => assert.throws(() => summarize(report, [file]), /^Error: Coverage missing, incomplete or inconsistent$/));
}

for (const scenario of ['empty', 'unrelated']) {
  test('rejects ' + scenario + ' capture', t => {
    const dir = temporaryCapture(t);
    mkdirSync(join(dir, 'tmp'));
    if (scenario === 'unrelated') {
      writeFileSync(join(dir, 'tmp/coverage-1.json'), JSON.stringify({ result: [{ url: 'file:///other.ts' }] }));
    }
    assert.throws(() => verifyCapture(dir, [file]), /Coverage missing/);
  });
}

test('the coverage CLI rejects an unknown suite without echoing input', async t => {
  const result = spawnSync(process.execPath, ['scripts/ci/coverage.mjs', 'sensitive-fixture'], {
    encoding: 'utf8', timeout: 10000,
  });
  await t.test('failure exit', () => assert.equal(result.status, 1));
  await t.test('no report', () => assert.equal(result.stdout, ''));
  await t.test('bounded error', () => assert.equal(result.stderr.trim(), 'Unknown coverage suite'));
});

test('web captures merge across workers and unexecuted TSX retains lines and branches', async t => {
  const dir = temporaryCapture(t);
  const files = ['first.ts', 'second.ts', 'unloaded.tsx'].map(name => join(dir, name));
  for (const filename of files.slice(0, 2)) {
    const { counts } = instrument('const value: number = 1;', filename);
    counts.s[0] = 1;
    writeFileSync(join(dir, 'capture-' + files.indexOf(filename) + '.json'), JSON.stringify({ [filename]: counts }));
  }
  writeFileSync(files[2], 'export const view = (ok: boolean) => ok ? <b /> : null;');
  const report = await readCoverage(dir, files, true);
  await t.test('unloaded lines', () => assert.equal(report[files[2]].lines.covered, 0));
  await t.test('unloaded branches', () => assert.equal(report[files[2]].branches.total, 2));
  await t.test('merged totals', () => assert.equal(summarize(report, files), 'Lines 2/3 (66.67%) · Branches 0/2 (0.00%)'));
});

for (const suite of ['web', 'unit']) {
  test(suite + ' command succeeds without a capture', async t => {
    const dir = temporaryCapture(t);
    writeFileSync(join(dir, 'npm'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    const summary = join(dir, 'summary');
    const result = spawnSync(process.execPath, ['scripts/ci/coverage.mjs', suite], {
      encoding: 'utf8', timeout: 15000, env: { ...process.env, PATH: dir, GITHUB_STEP_SUMMARY: summary },
    });
    await t.test('failure exit', () => assert.equal(result.status, 1));
    await t.test('missing report diagnostic', () => assert.match(result.stderr, /Missing or invalid coverage report/));
    await t.test('no published summary', () => assert.equal(existsSync(summary), false));
  });
}
