import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { render, type Catalog } from '../../scripts/database/erd.ts';

const template = [
  'Handwritten context',
  '<!-- erd:summary -->', 'Old count', '<!-- erd:rules 0 -->',
  '<!-- erd:tables app firms members -->',
  '```mermaid', 'erDiagram', '```',
  'Handwritten guidance',
].join('\n');

function snapshot(): Catalog {
  return {
    version: 7, rules: 'a'.repeat(64),
    tables: [
      { name: 'app.firms', columns: [{ name: 'id', type: 'uuid', required: true }],
        primary: ['id'], unique: [], foreign: [] },
      { name: 'app.members', columns: [
        { name: 'id', type: 'uuid', required: true },
        { name: 'firm_id', type: 'uuid', required: true },
        { name: 'until', type: 'timestamp with time zone', required: false },
      ], primary: ['id'], unique: [['firm_id']], foreign: [{ parent: 'app.firms', fields: ['firm_id'] }] },
    ],
  };
}

test('regeneration preserves editorial notes around a view', () =>
  assert.match(render(template, snapshot()), /^Handwritten context\n[\s\S]*\nHandwritten guidance$/));

test('physical catalog order does not affect the authored layout', () => {
  const catalog = snapshot();
  const original = render(template, catalog);
  catalog.tables.reverse();
  assert.equal(render(original, catalog), original);
});

test('nullable timestamps use the PostgreSQL shorthand and nullable marker', () =>
  assert.match(render(template, snapshot()), /timestamptz until "nullable"/));

test('a removed firm uniqueness constraint allows many memberships', () => {
  const catalog = snapshot();
  catalog.tables[1].unique = [];
  assert.ok(render(template, catalog).includes('firms ||..o{ members'));
});

test('a composite primary key with an identifying foreign key permits many children', () => {
  const catalog = snapshot();
  const child = catalog.tables[1];
  child.unique = [];
  child.primary = ['firm_id', 'id'];
  assert.ok(render(template, catalog).includes('firms ||--o{ members'));
});

test('a unique subset limits composite references to one child', () => {
  const catalog = snapshot();
  for (const table of catalog.tables) {
    table.columns.push({ name: 'scope', type: 'uuid', required: true });
    table.unique.push(['scope', 'id']);
  }
  catalog.tables[1].foreign[0].fields.unshift('scope');
  assert.ok(render(template, catalog).includes('firms ||..o| members'));
});

test('a nullable foreign key makes the parent optional', () => {
  const catalog = snapshot();
  catalog.tables[1].columns[1].required = false;
  assert.ok(render(template, catalog).includes('firms |o..o| members'));
});

test('a new table needs an explicit place in the guide', () =>
  assert.throws(() => render(template.replace('firms members', 'firms'), snapshot()), /Assign new tables.*app.members/));

test('a table cannot be defined twice', () =>
  assert.throws(() => render(template.replace('firms members', 'firms firms members'), snapshot()), /repeated/));

test('a missing closing fence cannot consume later prose', () =>
  assert.throws(() => render(template.replace('\n```\n', '\n'), snapshot()), /markers and fences/));

test('changes outside Mermaid cardinalities still update the rules fingerprint', () => {
  const catalog = snapshot();
  const original = render(template, catalog);
  catalog.rules = 'b'.repeat(64);
  assert.notEqual(render(original, catalog), original);
});

async function fixture(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), 'erd-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const root = join(cwd, 'docs', 'engineering');
  await mkdir(root, { recursive: true });
  const guide = join(root, 'database.md');
  await writeFile(guide, template);
  return {
    read: () => readFile(guide, 'utf8'),
    run(mode: string) {
      const result = spawnSync(process.execPath, [resolve('scripts/database/erd.ts'), mode], {
        cwd, encoding: 'utf8', input: JSON.stringify(snapshot()), timeout: 10000,
      });
      if (result.error) throw result.error;
      return result;
    },
  };
}

test('the CLI rejects a stale guide and explains how to regenerate it', async t => {
  const { run } = await fixture(t);
  const check = run('--check');
  assert.equal(check.status, 1, 'stale check must fail before checking the diagnostic');
  await t.test('the error points to the local command', () =>
    assert.match(check.stderr, /Run npm run db:erd/));
});

test('the CI command leaves a stale file untouched', async t => {
  const { run, read } = await fixture(t);
  run('--check');
  assert.equal(await read(), template);
});

test('the generated guide passes a fresh CLI check', async t => {
  const { run } = await fixture(t);
  assert.equal(run('--write').status, 0, 'write must succeed before checking the guide');
  await t.test('the regenerated file matches', () => assert.equal(run('--check').status, 0));
});
