import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { summarize, verifyCapture } from '../../scripts/ci/coverage.mjs';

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
