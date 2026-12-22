import assert from 'node:assert/strict';
import test from 'node:test';
import { ESLint } from 'eslint';
import { checkout } from '../integration/fixtures/review/checkout.mjs';

const lines = count => 'step();\n'.repeat(count);
const routine = count => 'function doWork() {\n' + lines(count - 2) + '}\n';
const branches = count => 'function choose(x) {\n' + 'if (x) return;\n'.repeat(count - 1) + '}\n';

test('a PR reports review prompts while warnings leave the check green', async t => {
  const { write, commit, run, git } = checkout(t);
  write('unchanged.ts', lines(301));
  write('removed.ts', lines(301));
  commit();
  git('rm', '-q', 'removed.ts');
  write('long file.ts', lines(301));
  write('function.tsx', routine(61) + 'const name = <span>Test</span>;');
  write('decisions.mjs', '/* eslint-disable complexity */\n' + branches(13));
  write('migration.sql', 'SELECT 1;\n'.repeat(301));
  commit();
  const { status, stdout } = run('HEAD^1', true);
  assert.equal(status, 0, 'readability warnings must be advisory');

  for (const [file, line, rule, actual] of [
    ['long file.ts', 301, 'max-lines', 301],
    ['function.tsx', 1, 'max-lines-per-function', 61],
    ['decisions.mjs', 2, 'complexity', 13],
    ['migration.sql', 1, 'max-lines', 301],
  ]) {
    await t.test(file + ' identifies the measured rule', () =>
      assert.ok(stdout.includes(`::warning file=${file},line=${line}::${rule} (${actual}) exceeds`)));
  }
  await t.test('unchanged and removed files do not count', () =>
    assert.match(stdout, /checked 4 files, 4 warnings/));
});

test('the local command reads tracked edits and new source, including fixtures', async t => {
  const { write, commit, run } = checkout(t);
  write('edited.js', lines(1));
  commit();
  write('edited.js', lines(301));
  write('boundary.ts', '// explanatory comment\n\n' + routine(60) + branches(12) + lines(227));
  write('new.py', 'pass\n'.repeat(301));
  write('ignored.md', lines(350));
  const { status, stdout } = run();
  assert.equal(status, 0, 'local review must finish');
  await t.test('tracked changed source is measured', () => assert.match(stdout, /edited.js:301 max-lines/));
  await t.test('untracked source is measured', () => assert.match(stdout, /new.py:1 max-lines/));
  await t.test('exact thresholds, blank lines and comments raise no warning', () =>
    assert.doesNotMatch(stdout, /boundary.ts/));
  await t.test('notes stay outside the source inventory', () => assert.match(stdout, /checked 3 files, 2 warnings/));
  await t.test('local output omits workflow commands', () => assert.doesNotMatch(stdout, /::warning/));
});

test('a repository audit measures current sources even without a base branch', async t => {
  const { write, commit, remove, run } = checkout(t);
  write('.gitignore', 'build.ts\n');
  write('existing.ts', routine(61));
  write('removed.sh', lines(301));
  commit();
  remove('removed.sh');
  write('new.sql', lines(301));
  write('build.ts', lines(301));

  const { status, stdout } = run('--all');
  assert.equal(status, 0, 'full audit must finish independently of origin/main');
  await t.test('unchanged code is measured', () =>
    assert.match(stdout, /existing.ts:1 max-lines-per-function/));
  await t.test('new sources are visible before staging', () =>
    assert.match(stdout, /new.sql:1 max-lines/));
  await t.test('unstaged deletions and ignored builds are omitted', () =>
    assert.match(stdout, /checked 2 files, 2 warnings/));
});

test('a missing comparison base fails the command', t => {
  const { run } = checkout(t);
  assert.equal(run('unknown-revision').status, 1);
});

test('malformed source cannot be counted as a successful review', async t => {
  const { write, commit, run } = checkout(t);
  write('parse.ts', lines(1));
  commit();
  write('parse.ts', 'const privateExample = ;');
  const { status, stdout, stderr } = run();
  assert.equal(status, 1, 'parse failure must stop the command');
  await t.test('no success summary', () => assert.equal(stdout, ''));
  await t.test('no source or parser details', () =>
    assert.equal(stderr.trim(), 'Readability review incomplete. Check the Git base and changed source files.'));
});

test('workflow warnings contain only a bounded filename and measurement', async t => {
  const { write, commit, run } = checkout(t);
  write('changed.ts', lines(1));
  commit();
  write('file%0A,::notice::demo.ts', lines(301));
  const { status, stdout } = run('HEAD', true);
  assert.equal(status, 0, 'filename check must complete');
  await t.test('emit one sanitized location', () =>
    assert.match(stdout, /^::warning file=file_0A___notice__demo\.ts,line=301::max-lines /m));
});

test('a source symlink fails the scan without reading its target', t => {
  const { write, commit, run, link } = checkout(t);
  write('target.txt', lines(301));
  commit();
  link('target.txt', 'linked.ts');
  assert.equal(run().status, 1);
});

for (const [choice, violations] of [
  ['allowed ? one : two', 0],
  ['allowed ? one : ready ? two : three', 1],
  ['allowed ? (ready ? one : two) : three', 1],
]) {
  test('required lint checks ' + choice, async () => {
    const [result] = await new ESLint().lintText('export const label = ' + choice + ';', { filePath: 'example.ts' });
    const errors = result.messages.filter(message => message.severity === 2).map(message => message.ruleId);
    assert.deepEqual(errors, Array(violations).fill('no-nested-ternary'));
  });
}

const pair = 'query(enabled ? extended : original, enabled /* same decision */ ? scoped : basic);';

for (const [shape, code] of [
  ['call arguments', pair],
  ['constructor arguments', 'new Delivery(active ? next : first, active ? body : initial);'],
  ['related fields', 'const record = { role: ok ? member : admin, label: ok ? a : b };'],
  ['array elements', 'const values = [ok ? a : b, ok ? c : d];'],
  ['adjacent declarations', 'const url = user.ready ? current : initial;\nconst body = user.ready ? next : first;'],
]) {
  test('local review identifies one repeated condition in ' + shape, async t => {
    const { write, commit, run } = checkout(t);
    write('change.ts', '');
    commit();
    write('change.ts', code);
    const { status, stdout } = run();
    assert.equal(status, 0, 'the local review must complete');
    await t.test('one review prompt', () => assert.match(stdout, /checked 1 files, 1 warnings/));
  });
}

test('a PR annotates the repeated decision without exposing its expression', async t => {
  const { write, commit, run } = checkout(t);
  write('binding.ts', '');
  commit();
  write('binding.ts', pair.replaceAll('enabled', 'privateExample'));
  commit();
  const { status, stdout } = run('HEAD^1', true);
  assert.equal(status, 0, 'PR advice must remain non-blocking');
  await t.test('second choice is located', () =>
    assert.match(stdout, /::warning file=binding.ts,line=1::Repeated condition/));
  await t.test('source is private', () => assert.doesNotMatch(stdout, /privateExample|extended|scoped/));
});

test('independent values, a single paired choice and later reads do not need a prompt', async t => {
  const { write, commit, run } = checkout(t);
  write('review.ts', '');
  commit();
  write('review.ts', [
    'const selected = enabled ? { path: next, body } : { path: first };',
    'send(selected, ready ? target : fallback, compact ? small : normal);',
    'const before = active ? a : b;',
    'await refresh();',
    'const after = active ? c : d;',
    'function other() { return active ? a : b; }',
  ].join('\n'));
  const { status, stdout } = run();
  assert.equal(status, 0, 'valid source must complete the review');
  await t.test('no review prompts', () => assert.match(stdout, /checked 1 files, 0 warnings/));
});
