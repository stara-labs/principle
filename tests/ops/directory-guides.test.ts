import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, before, test, type TestContext } from 'node:test';
import { validate } from '../../scripts/docs/guides.ts';
import { folders, generate } from '../../scripts/docs/inventory.ts';
import { databaseConfig, flowConfig, relationshipConfig, sequenceConfig } from '../../scripts/docs/mermaid-styles.ts';
import { checkRelationships } from '../../scripts/docs/relationships.ts';

const readme = 'apps/README.md';
const target = 'Shared guide.md';
const source = 'apps/Example module.js';
const explanation = '[Shared](../Shared%20guide.md#entry)\n[Module](Example%20module.js)';
const flow = [
  '', '', '```mermaid', '---', 'config:', '  themeCSS: |',
  '    .node, .node *, .actor { filter: none !important; }',
  '  htmlLabels: false', '  flowchart:', '    htmlLabels: false', '    wrappingWidth: 400', '---',
  'flowchart LR', ' A --> B',
  ' classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px',
  ' classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500',
  ' class A entry', '```', '',
].join('\n');
const labeled = flow.replace(flowConfig(false), flowConfig(true)).replace('-->', '-->|Read sample|');
const guide = explanation + flow;
const statement = 'export function example() {}\n';

function repository(entries: Record<string, string>) {
  const files = new Set(Object.keys(entries));
  const repo = { files, text: new Map(Object.entries(entries)) };
  return {
    issues: () => validate(repo, folders(files)),
    inventory: () => generate(folders(files), repo),
  };
}

test('new code needs a guide diagram even when it already has a file link', () => {
  const repo = repository({ [readme]: '[Module](example.ts)', 'apps/example.ts': statement });
  assert.match(repo.issues().join('\n'), /flowchart or sequence diagram/);
});

test('a SQL file needs a diagram that identifies the query', () => {
  const repo = repository({ [readme]: '[Observer](observer.sql)' + flow, 'apps/observer.sql': 'SELECT 1' });
  assert.match(repo.issues().join('\n'), /name observer.sql in a diagram/);
});

test('a SQL flow does not replace its database reference', () => {
  const repo = repository({ [readme]: '[Query](read.sql)' + flow.replace('A --> B', 'A[read.sql] --> B'),
    'apps/read.sql': 'SELECT 1' });
  assert.match(repo.issues().join('\n'), /add an ERD/);
});

test('an obsolete heading fails even if the target exists', () => {
  const repo = repository({ [readme]: guide, [source]: statement, [target]: '# Renamed' });
  assert.match(repo.issues().join('\n'), /missing heading .*#entry/);
});

test('aliased exports and named types are collected without running modules', () => {
  const repo = repository({
    'apps/view.ts': 'throw Error(); export { run as start }; export type { Form };',
  });
  assert.match(repo.inventory(), /`start`, `type Form`/);
});

test('SQL privilege references do not become inferred foreign keys', () => {
  const repo = repository({ 'apps/check.sql': "select has_function_privilege('firm_access.offer(uuid)','execute')" });
  assert.match(repo.inventory(), /`firm_access.offer`/);
});

const canonical = '```mermaid\nerDiagram\n firms ||..o{ members : "firm_id"\n```\n';
test('a guide cannot invent a different cardinality', () => {
  const drift = canonical.replace('o{', 'o|');
  assert.match(checkRelationships(readme, drift, canonical).join('\n'), /firms → members/);
});

test('the migrated catalog checks the entire composite reference, including its leading column', () => {
  const catalog = {
    version: 1, rules: 'a'.repeat(64),
    tables: [{ name: 'app.members', columns: [], primary: [], unique: [],
      foreign: [{ parent: 'app.firms', fields: ['scope_id', 'firm_id'] }] }],
  };
  const drift = canonical.replace('firm_id', 'other_id, firm_id');
  assert.match(checkRelationships(readme, drift, canonical, catalog).join('\n'), /other_id, firm_id/);
});

let root: string;
let origin: string;

function run(cwd: string, command: string, ...args: string[]) {
  const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', env, timeout: 30000 });
  if (result.error) throw result.error;
  return result;
}

function requireSuccess(cwd: string, command: string, ...args: string[]) {
  const result = run(cwd, command, ...args);
  if (result.status !== 0) throw new Error(`${command} ${args[0]} prerequisite failed: ${result.stderr}`);
  return result.stdout.trim();
}

async function write(cwd: string, path: string, value: string) {
  await mkdir(dirname(join(cwd, path)), { recursive: true });
  await writeFile(join(cwd, path), value);
}

function commit(cwd: string) {
  return run(cwd, 'git', '-c', 'user.name=Test', '-c', 'user.email=fixture@example.test',
    'commit', '-qm', 'docs: verify guide fixture');
}

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'guide checks '));
  origin = join(root, 'original');
  requireSuccess(root, 'git', 'init', '-q', origin);
  await Promise.all(['scripts/docs', '.githooks', 'package.json'].map(file =>
    cp(file, join(origin, file), { recursive: true })));
  await Promise.all([write(origin, readme, guide), write(origin, source, statement),
    write(origin, target, '# Entry\n'), mkdir(join(origin, 'docs/engineering'), { recursive: true })]);
  requireSuccess(origin, 'git', 'add', '.');
  const generated = repository({ [readme]: guide, [source]: statement }).inventory();
  await write(origin, 'docs/engineering/directory-inventory.md', generated);
  requireSuccess(origin, 'git', 'add', 'docs');
  if (commit(origin).status !== 0) throw new Error('Fixture history setup failed.');
});
after(async () => { if (root) await rm(root, { recursive: true, force: true }); });

async function clone(t: TestContext, install = true) {
  const cwd = await mkdtemp(join(root, 'checkout '));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  requireSuccess(root, 'git', 'clone', '--quiet', origin, cwd);
  await symlink(resolve('node_modules'), join(cwd, 'node_modules'), 'dir');
  if (install) requireSuccess(cwd, 'npm', 'run', 'hooks:install');
  return {
    cwd,
    write: (file: string, data: string) => write(cwd, file, data),
    git: (...args: string[]) => requireSuccess(cwd, 'git', ...args),
    stage: (...paths: string[]) => requireSuccess(cwd, 'git', 'add', '--', ...paths),
  };
}

function styleIssues(markdown: string) {
  return repository({ 'docs/plan.md': markdown }).issues();
}

test('a styled flowchart in a blockquote passes', () => {
  const quote = flow.trim().split('\n').map(line => '> ' + line).join('\r\n');
  assert.deepEqual(styleIssues(quote), []);
});

test('a cycle can designate an existing node as its entry', () =>
  assert.deepEqual(styleIssues(flow.replace('A --> B', 'A --> B --> A').replace('class A entry', 'class B entry')), []));

test('grouped targets do not become starts when they have outgoing edges', () =>
  assert.deepEqual(styleIssues(flow.replace('A --> B', 'A --> B & C\n C --> D')), []));

test('an ampersand in a node label does not add a start', () =>
  assert.deepEqual(styleIssues(flow.replace('A --> B', 'A[Read & write] --> B')), []));

test('a literal fence inside a Markdown example is not a diagram', () =>
  assert.deepEqual(styleIssues('````markdown\n' + canonical + '````'), []));

test('the diagnostic identifies the second diagram outside the directory guides', () =>
  assert.match(styleIssues(flow + canonical).join('\n'), /docs\/plan.md — Mermaid #2 .*relationship/));

test('a standalone Mermaid file must also use the Stara styles', () =>
  assert.match(repository({ 'diagram.mmd': 'sequenceDiagram\nA->>B: Request' }).issues().join('\n'), /actor and lifeline/));

test('a new diagram type cannot silently opt out of styling', () =>
  assert.match(styleIssues('~~~Mermaid\npie\n "A" : 1\n~~~').join('\n'), /reviewed style/));

test('a labeled arrow with the adaptive background passes', () =>
  assert.deepEqual(styleIssues(labeled), []));

for (const [scenario, changed, diagnostic] of [
  ['a node glow', flow.replace('filter: none', 'filter: blur(1px)'), /flat nodes/],
  ['a narrow node', flow.replace('wrappingWidth: 400', 'wrappingWidth: 240'), /wrapping width/],
  ['a gray label box', labeled.replace('#0d1117', '#555555'), /edge contrast/],
  ['late edge sizing', labeled.replace('.edgeLabels text', '.edgeLabel text'), /edge contrast/],
  ['HTML labels', flow.replace('htmlLabels: false', 'htmlLabels: true'), /SVG labels/],
  ['an unprotected edge label', flow.replace('-->', '-->|read|'), /edge contrast/],
  ['a text edge without contrast', flow.replace('-->', '-- read -->'), /edge contrast/],
  ['a changed outline', flow.replace('#7874e6', '#ffffff'), /classDef/],
  ['the wrong entry node', flow.replace('class A entry', 'class B entry'), /class A entry/],
  ['an unmarked grouped start', flow.replace('A --> B', 'A & C --> B'), /class A,C entry/],
  ['a second unmarked start', flow.replace('A --> B', 'A --> B\n C --> B'), /class A,C entry/],
  ['a commented entry style', flow.replace('classDef entry', '%% classDef entry'), /classDef/],
  ['an inline override', flow.replace('A --> B', 'A --> B; style B fill:red'), /overrides/],
] as const) {
  test('a flowchart rejects ' + scenario, () => assert.match(styleIssues(changed).join('\n'), diagnostic));
}

test('an ERD with a changed relationship background fails', () => {
  const drift = databaseConfig.replace('#0d1117', '#ffffff');
  assert.match(styleIssues(canonical.replace('erDiagram', drift + '\nerDiagram')).join('\n'), /adaptive relationship/);
});

test('inline ERD columns require table styling even when the diagram also has relationships', () => {
  const mixed = canonical.replace('erDiagram', relationshipConfig + '\nerDiagram\n firms { uuid id PK }');
  assert.match(styleIssues(mixed).join('\n'), /native SVG table/);
});

test('a custom sequence box cannot override the adaptive background', () => {
  const source = sequenceConfig + '\nsequenceDiagram\n box rgb(0,0,0) dark\n participant A\n end';
  assert.match(repository({ 'chart.mermaid': source }).issues().join('\n'), /custom sequence backgrounds/);
});

test('an altered sequence actor outline fails', () => {
  const drift = sequenceConfig.replace('#7874e6', '#000000');
  assert.match(styleIssues('```mermaid\n' + drift + '\nsequenceDiagram\nA->>B: Read\n```').join('\n'), /actor and lifeline/);
});

test('the hook rejects a staged unstyled diagram even after a working-tree repair', async t => {
  const repo = await clone(t);
  await repo.write('plan.md', canonical);
  repo.stage('plan.md');
  await repo.write('plan.md', flow);
  const rejected = commit(repo.cwd);
  if (rejected.status !== 1) throw new Error('An unstyled staged ERD should block the commit.');
  await t.test('names the offending block', () => assert.match(rejected.stderr, /plan.md — Mermaid #1/));
  repo.stage('plan.md');
  const repaired = commit(repo.cwd);
  await t.test('accepts the staged repair', () => assert.equal(repaired.status, 0, repaired.stderr));
});

test('installation preserves a pre-existing hooks path', async t => {
  const repo = await clone(t, false);
  repo.git('config', 'core.hooksPath', 'custom-hooks');
  const result = run(repo.cwd, 'npm', 'run', 'hooks:install');
  if (result.status !== 1) throw new Error('Expected installation to refuse the custom path.');
  assert.equal(repo.git('config', '--get', 'core.hooksPath'), 'custom-hooks');
});

test('installation leaves existing default hooks active', async t => {
  const repo = await clone(t, false);
  await repo.write('.git/hooks/post-merge', '#!/bin/sh\nexit 0\n');
  const result = run(repo.cwd, 'npm', 'run', 'hooks:install');
  if (result.status !== 1) throw new Error('Expected installation to respect existing hooks.');
  assert.equal(run(repo.cwd, 'git', 'config', '--get', 'core.hooksPath').status, 1);
});

test('a fresh clone rejects a staged new directory with an untracked README', async t => {
  const repo = await clone(t);
  await repo.write('apps/new folder/README.md', '[File](file.txt)');
  await repo.write('apps/new folder/file.txt', 'Data');
  repo.stage('apps/new folder/file.txt');
  const rejected = commit(repo.cwd);
  if (rejected.status !== 1) throw new Error('Expected an untracked guide to block commit.');
  assert.match(rejected.stderr, /apps\/new folder\/README.md — add a guide/);
});

test('intent-to-add files are outside the proposed commit', async t => {
  const repo = await clone(t);
  await repo.write('apps/draft.ts', statement);
  repo.git('add', '-N', '--', 'apps/draft.ts');
  await repo.write(readme, guide + '\nReviewed.\n');
  repo.stage(readme);
  const result = commit(repo.cwd);
  assert.equal(result.status, 0, result.stderr);
});

test('a genuinely staged empty file still needs a guide entry', async t => {
  const repo = await clone(t);
  await repo.write('apps/empty.txt', '');
  repo.stage('apps/empty.txt');
  const rejected = commit(repo.cwd);
  if (rejected.status !== 1) throw new Error('Expected missing inventory entry to block commit.');
  assert.match(rejected.stderr, /add a local link explaining apps\/empty.txt/);
});

test('a staged broken link remains broken until its repair is staged', async t => {
  const repo = await clone(t);
  await repo.write(readme, guide.replace('Shared%20guide', 'Unknown'));
  repo.stage(readme);
  await repo.write(readme, guide + '\nReviewed.\n');
  const rejected = commit(repo.cwd);
  if (rejected.status !== 1) throw new Error('Broken staged link was not rejected.');
  await t.test('diagnostic identifies the staged target', () => assert.match(rejected.stderr, /missing link target .*Unknown/));
  repo.stage(readme);
  const recovered = commit(repo.cwd);
  await t.test('staging the repair permits the commit', () => assert.equal(recovered.status, 0, recovered.stderr));
});

test('renaming a target breaks an inbound link from an unchanged guide', async t => {
  const repo = await clone(t);
  repo.git('mv', target, 'Other.md');
  const rejected = commit(repo.cwd);
  if (rejected.status !== 1) throw new Error('Expected a stale link to block commit.');
  assert.match(rejected.stderr, /missing link target .*Shared%20guide/);
});

test('a target removed from the index cannot satisfy a link from the working tree', async t => {
  const repo = await clone(t);
  repo.git('rm', '--cached', '--', target);
  const rejected = commit(repo.cwd);
  if (rejected.status !== 1) throw new Error('Expected the indexed deletion to block the commit.');
  assert.match(rejected.stderr, /missing link target .*Shared%20guide/);
});

test('new exports require regeneration and explicit staging in a linked worktree', async t => {
  const repo = await clone(t);
  const cwd = join(root, 'linked checkout');
  repo.git('worktree', 'add', '--detach', cwd, 'HEAD');
  await symlink(resolve('node_modules'), join(cwd, 'node_modules'), 'dir');
  await write(cwd, source, statement + 'export const extra = 3;\n');
  requireSuccess(cwd, 'git', 'add', source);
  const tree = requireSuccess(cwd, 'git', 'write-tree');
  const rejected = commit(cwd);
  if (rejected.status !== 1) throw new Error('Stale inventory was not rejected.');
  const afterFailure = requireSuccess(cwd, 'git', 'write-tree');
  await t.test('failure gives the recovery command', () => assert.match(rejected.stderr, /npm run docs:generate/));
  await t.test('the hook did not stage anything', () => assert.equal(afterFailure, tree));
  requireSuccess(cwd, 'npm', 'run', 'docs:generate');
  requireSuccess(cwd, 'git', 'add', 'docs/engineering/directory-inventory.md');
  const recovered = commit(cwd);
  await t.test('the regenerated index commits', () => assert.equal(recovered.status, 0, recovered.stderr));
});
