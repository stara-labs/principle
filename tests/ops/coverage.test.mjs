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

test('rejects missing sources, bad counts and inconsistent reports', () => {
  for (const report of [
    {}, { total: counts }, { total: counts, wrong: counts },
    { total: counts, [file]: { lines: counts.lines } },
    { total: counts, [file]: { ...counts, lines: { covered: 2, total: 4 } } },
    { total: counts, [file]: { ...counts, lines: { covered: 'sensitive-fixture', total: 4 } } },
  ]) assert.throws(() => summarize(report, [file]), /^Error: Coverage missing, incomplete or inconsistent$/);
});

test('an empty capture or unrelated process cannot stand in for Node coverage', t => {
  const dir = mkdtempSync(join(tmpdir(), 'capture-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'tmp'));
  assert.throws(() => verifyCapture(dir, [file]), /Coverage missing/);
  writeFileSync(join(dir, 'tmp/coverage-1.json'), JSON.stringify({ result: [{ url: 'file:///other.ts' }] }));
  assert.throws(() => verifyCapture(dir, [file]), /Coverage missing/);
});

test('the coverage CLI rejects an unknown suite without echoing input', () => {
  const result = spawnSync(process.execPath, ['scripts/ci/coverage.mjs', 'sensitive-fixture'], {
    encoding: 'utf8', timeout: 10000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(), 'Unknown coverage suite');
});

test('web captures merge across workers and unexecuted TSX retains lines and branches', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'web-capture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = ['first.ts', 'second.ts', 'unloaded.tsx'].map(name => join(dir, name));
  for (const filename of files.slice(0, 2)) {
    const { counts } = instrument('const value: number = 1;', filename);
    counts.s[0] = 1;
    writeFileSync(join(dir, 'capture-' + files.indexOf(filename) + '.json'), JSON.stringify({ [filename]: counts }));
  }
  writeFileSync(files[2], 'export const view = (ok: boolean) => ok ? <b /> : null;');
  const report = await readCoverage(dir, files, true);
  assert.equal(report[files[2]].lines.covered, 0);
  assert.equal(report[files[2]].branches.total, 2);
  assert.equal(summarize(report, files), 'Lines 2/3 (66.67%) · Branches 0/2 (0.00%)');
});

test('a successful command without a capture cannot publish either report', t => {
  const dir = mkdtempSync(join(tmpdir(), 'missing-capture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'npm'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const summary = join(dir, 'summary');
  for (const suite of ['web', 'unit']) {
    const result = spawnSync(process.execPath, ['scripts/ci/coverage.mjs', suite], {
      encoding: 'utf8', timeout: 15000, env: { ...process.env, PATH: dir, GITHUB_STEP_SUMMARY: summary },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Missing or invalid coverage report/);
    assert.equal(existsSync(summary), false);
  }
});
