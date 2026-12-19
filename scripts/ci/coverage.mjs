import { spawnSync } from 'node:child_process';
import { appendFileSync, globSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const server = ['apps/api/**/*.ts', 'deploy/database/src/**/*.ts'];
const suites = new Map([
  ['unit', { label: 'API unit', sources: server, command: ['npm', 'test'] }],
  ['integration', { label: 'PostgreSQL integration', sources: server, command: ['npm', 'run', 'test:integration'] }],
  ['smoke', { label: 'Staging verifier', sources: ['deploy/staging-smoke/**/*.mjs'],
    command: ['node', '--test', 'tests/ops/staging-candidate.test.mjs', 'tests/ops/staging-smoke.test.mjs'] }],
  ['web', { label: 'Web', sources: ['apps/web/**/*.{ts,tsx}'], command: ['npm', 'test', '--workspace', 'apps/web'] }],
]);

function requireReport(valid) {
  if (!valid) throw new Error('Coverage missing, incomplete or inconsistent');
}

// Recompute totals from the expected files. Neither source paths nor arbitrary
// reporter text belong in the public job summary.
function summarize(report, expected) {
  const files = Object.keys(report).filter(key => key !== 'total');
  requireReport(expected.length > 0 && expected.length === files.length);
  function metric(name) {
    let covered = 0;
    let total = 0;
    for (const file of expected) {
      const counts = report[file]?.[name];
      requireReport(Number.isSafeInteger(counts?.covered) && Number.isSafeInteger(counts.total)
        && counts.covered >= 0 && counts.covered <= counts.total);
      covered += counts.covered;
      total += counts.total;
    }
    requireReport(total > 0 && report.total?.[name]?.total === total && report.total[name].covered === covered);
    return `${covered}/${total} (${(100 * covered / total).toFixed(2)}%)`;
  }
  return `Lines ${metric('lines')} · Branches ${metric('branches')}`;
}

// c8 --all can synthesize empty entries even without a V8 capture. Check
// for actual scoped input independently of the measured percentage.
function verifyCapture(dir, expected) {
  const urls = new Set(expected.map(file => pathToFileURL(file).href));
  let observed = false;
  for (const file of globSync('tmp/coverage-*.json', { cwd: dir })) {
    const { result } = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    if (result.some(script => urls.has(script.url) && script.functions.length > 0)) observed = true;
  }
  requireReport(observed);
}

function collect(key) {
  const suite = suites.get(key);
  const { label, sources, command } = suite;
  const expected = globSync(sources, { exclude: ['**/node_modules/**', '**/*.d.ts'] }).map(file => resolve(file));
  const dir = mkdtempSync(join(tmpdir(), 'principle-coverage-'));
  try {
    const [program, ...args] = key === 'web'
      ? [...command, '--', '--coverage.enabled', '--coverage.provider=v8', '--coverage.reporter=json-summary',
        '--coverage.reportsDirectory=' + dir, ...sources.map(pattern => '--coverage.include=' + pattern)]
      : ['c8', '--all', '--reporter=json-summary', '--reports-dir=' + dir,
        ...sources.map(pattern => '--include=' + pattern), ...command];
    const env = { ...process.env };
    delete env.GITHUB_STEP_SUMMARY;
    delete env.NODE_V8_COVERAGE;
    const run = spawnSync(program, args, { stdio: 'inherit', env });
    if (run.status !== 0) throw new Error('Test or coverage command failed');
    let report;
    try {
      if (key !== 'web') verifyCapture(dir, expected);
      report = JSON.parse(readFileSync(join(dir, 'coverage-summary.json'), 'utf8'));
    } catch {
      throw new Error('Missing or invalid coverage report');
    }
    const summary = `### ${label} coverage\n\n${summarize(report, expected)}\n`;
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
    console.log(summary);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  if (!suites.has(process.argv[2])) {
    console.error('Unknown coverage suite');
    process.exitCode = 1;
  } else {
    collect(process.argv[2]);
  }
}

export { summarize, verifyCapture };
