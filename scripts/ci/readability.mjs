import { execFileSync } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { advice, relatedChoices } from './related-choices.mjs';

const fileLimit = 300;
const functionLimit = 60;
const complexityLimit = 12;
const javascript = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const otherSource = new Set(['.py', '.sh', '.sql', '.css', '.tf', '.hcl', '.yml', '.yaml']);
const countCode = { skipBlankLines: true, skipComments: true };

// Run separately from mandatory lint so advice cannot lower the zero-warning gate.
function reviewer() {
  return new ESLint({
    overrideConfigFile: true,
    allowInlineConfig: false,
    ignore: false,
    overrideConfig: [
      {
        files: ['**/*.{js,jsx,cjs,mjs,ts,tsx,cts,mts}'],
        languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
        plugins: { principle: { rules: { 'related-choices': relatedChoices } } },
        rules: {
          'principle/related-choices': 'warn',
          'max-lines': ['warn', { ...countCode, max: fileLimit }],
          'max-lines-per-function': ['warn', { ...countCode, max: functionLimit, IIFEs: true }],
          complexity: ['warn', complexityLimit],
        },
      },
      { files: ['**/*.{ts,tsx,cts,mts}'], languageOptions: { parser: tseslint.parser } },
    ],
  });
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function changedPaths(base) {
  const revision = git('rev-parse', '--verify', '--end-of-options', base + '^{commit}').trim();
  const start = git('merge-base', revision, 'HEAD').trim();
  return git('diff', '--name-only', '-z', '--diff-filter=ACMRT', start, '--').split('\0');
}

function trackedPaths() {
  // The index still lists files deleted locally until their removal is staged.
  const deleted = new Set(git('ls-files', '--deleted', '-z').split('\0'));
  return git('ls-files', '--cached', '-z').split('\0').filter(path => !deleted.has(path));
}

function sourceFiles(target) {
  const tracked = target === '--all' ? trackedPaths() : changedPaths(target);
  const untracked = git('ls-files', '--others', '--exclude-standard', '-z').split('\0');
  return [...new Set([...tracked, ...untracked])]
    .filter(name => javascript.test(name) || otherSource.has(extname(name)) || name.endsWith('Dockerfile'))
    .sort();
}

async function inspect(engine, name) {
  // Never follow a changed link out of a worktree.
  if (!(await lstat(name)).isFile() || await realpath(name) !== resolve(name)) {
    throw new Error('Expected a regular source file');
  }
  const code = await readFile(name, 'utf8');
  if (javascript.test(name)) {
    const [result] = await engine.lintText(code, { filePath: name });
    if (!result || result.messages.some(message => !message.ruleId || message.fatal)) {
      throw new Error('Source could not be measured');
    }
    // ESLint embeds identifiers in messages. Extract only the numeric measurement.
    return result.messages.map(({ ruleId, line, message }) => ({
      ruleId, line, measured: message.match(/(\d+)\)?\. Maximum allowed is \d+\.$/)?.[1],
    }));
  }
  const lines = code.split(/\r?\n/).filter(line => line.trim()).length;
  return lines > fileLimit ? [{ ruleId: 'max-lines', line: 1, measured: lines }] : [];
}

function reviewMessage({ ruleId, measured }) {
  if (ruleId === 'principle/related-choices') return advice;
  const limits = {
    'max-lines': fileLimit,
    'max-lines-per-function': functionLimit,
    complexity: complexityLimit,
  };
  const value = measured ? ' (' + measured + ')' : '';
  return ruleId + value + ' exceeds ' + limits[ruleId] + '. Review and record the decision.';
}

function report(name, finding) {
  // Do not print source excerpts or turn a filename into a workflow command.
  const path = name.replace(/[^a-zA-Z0-9_./ -]/g, '_');
  const { line } = finding;
  const message = reviewMessage(finding);
  console.log(path + ':' + line + ' ' + message);
  if (process.env.GITHUB_ACTIONS === 'true') {
    console.log('::warning file=' + path + ',line=' + line + '::' + message);
  }
}

async function review(target) {
  const engine = reviewer();
  const files = sourceFiles(target);
  let count = 0;
  for (const name of files) {
    const findings = await inspect(engine, name);
    for (const finding of findings) report(name, finding);
    count += findings.length;
  }
  console.log('Readability review checked ' + files.length + ' files, ' + count + ' warnings.');
}

try {
  if (process.argv.length > 3) throw new Error('Expected a base or --all');
  await review(process.argv[2] ?? 'origin/main');
} catch {
  console.error('Readability review incomplete. Check the Git base and changed source files.');
  process.exitCode = 1;
}
