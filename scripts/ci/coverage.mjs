import { mergeProcessCovs } from '@bcoe/v8-coverage';
import coverage from 'istanbul-lib-coverage';
import v8ToIstanbul from 'v8-to-istanbul';
import { instrument } from './web-coverage.config.mjs';
import { spawnSync } from 'node:child_process';
import { appendFileSync, globSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const server = ['apps/api/**/*.ts', 'apps/operator/accounts/*.ts', 'apps/operator/server/**/*.ts', 'apps/operator/identity/**/*.ts', 'deploy/database/src/**/*.ts'];
const suites = new Map([
  ['unit', { label: 'API and operator unit', sources: [...server, 'apps/operator/sign-in/src/authentication.ts'], command: ['npm', 'test'] }],
  ['integration', { label: 'PostgreSQL integration', sources: server, command: ['npm', 'run', 'test:integration'] }],
  ['smoke', { label: 'Staging verifier', sources: ['deploy/staging-smoke/**/*.mjs'],
    command: ['node', '--test', 'tests/ops/staging-candidate.test.mjs', 'tests/ops/staging-smoke.test.mjs'] }],
  ['web', { label: 'Web', sources: ['apps/web/**/*.{ts,tsx}', 'apps/operator/accounts/*.tsx', 'apps/operator/web/src/**/*.{ts,tsx}', 'apps/operator/sign-in/src/**/*.{ts,tsx}'], command: ['npm', 'test', '--workspace', 'apps/web'] }],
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

// Filter before merging so other npm processes cannot count as evidence.
function verifyCapture(dir, expected) {
  const urls = new Set(expected.map(file => pathToFileURL(file).href));
  const captures = globSync('tmp/coverage-*.json', { cwd: dir }).map(file => {
    const { result } = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    return { result: result.filter(script => urls.has(script.url) && script.functions.length > 0) };
  });
  const { result } = mergeProcessCovs(captures);
  requireReport(result.length > 0);
  return new Map(result.map(script => [script.url, script.functions]));
}

async function readCoverage(dir, expected, web) {
  const map = coverage.createCoverageMap({});
  if (web) {
    for (const file of globSync('capture-*.json', { cwd: dir })) {
      map.merge(JSON.parse(readFileSync(join(dir, file), 'utf8')));
    }
    requireReport(map.files().some(file => expected.includes(file)));
    for (const file of expected) {
      if (!map.files().includes(file)) map.addFileCoverage(instrument(readFileSync(file, 'utf8'), file).counts);
    }
  } else {
    const captures = verifyCapture(dir, expected);
    for (const file of expected) {
      const converter = v8ToIstanbul(file, 0);
      await converter.load();
      // v8-to-istanbul's empty-report convention marks unexecuted files uncovered.
      converter.applyCoverage(captures.get(pathToFileURL(file).href) ?? [{
        functionName: '(empty-report)', isBlockCoverage: true,
        ranges: [{ startOffset: 0, endOffset: readFileSync(file, 'utf8').length, count: 0 }],
      }]);
      map.merge(converter.toIstanbul());
    }
  }
  const report = { total: map.getCoverageSummary().toJSON() };
  for (const file of map.files()) report[file] = map.fileCoverageFor(file).toSummary().toJSON();
  return report;
}

async function collect(key) {
  const suite = suites.get(key);
  const { label, sources, command } = suite;
  const expected = globSync(sources, { exclude: ['**/node_modules/**', '**/*.d.ts'] }).map(file => resolve(file));
  const dir = mkdtempSync(join(tmpdir(), 'principle-coverage-'));
  try {
    const [program, ...args] = command;
    const env = { ...process.env };
    delete env.GITHUB_STEP_SUMMARY;
    delete env.NODE_V8_COVERAGE;
    if (key === 'web') {
      args.push('--', '--config', resolve('scripts/ci/web-coverage.config.mjs'));
      writeFileSync(join(dir, 'sources.json'), JSON.stringify(expected));
      env.PRINCIPLE_COVERAGE_DIR = dir;
    } else {
      env.NODE_V8_COVERAGE = join(dir, 'tmp');
    }
    const run = spawnSync(program, args, { stdio: 'inherit', env });
    if (run.status !== 0) throw new Error('Test or coverage command failed');
    let report;
    try {
      report = await readCoverage(dir, expected, key === 'web');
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
    await collect(process.argv[2]);
  }
}

export { readCoverage, summarize, verifyCapture };
