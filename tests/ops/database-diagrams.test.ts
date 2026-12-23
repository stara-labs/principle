import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { render, type Catalog } from '../../scripts/database/render.ts';

const template = [
  'Handwritten context',
  '<!-- erd:summary -->', 'Old count', '<!-- erd:rules 0 -->',
  '<!-- erd:tables app firms members -->',
  '```mermaid', 'erDiagram', '```', '<!-- /erd:tables -->',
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

test('the Prisma ledger preserves timestamp precision in Mermaid', () => {
  const catalog = snapshot();
  catalog.tables[0].name = 'app._prisma_migrations';
  catalog.tables[0].columns[0].type = 'timestamp(6) with time zone';
  catalog.tables[1].foreign[0].parent = 'app._prisma_migrations';
  const layout = template.replace('app firms members', 'app _prisma_migrations members');
  assert.match(render(layout, catalog), /timestamptz\(6\) id/);
});

test('database references reserve room for full table names', () =>
  assert.match(render(template, snapshot()), /minEntityWidth: 200/));

test('regeneration preserves editorial notes around a view', () =>
  assert.match(render(template, snapshot()), /^Handwritten context\n[\s\S]*\nHandwritten guidance$/));

test('the summary reports the number of successful Prisma migrations', () =>
  assert.match(render(template, { ...snapshot(), version: 9 }), /\*\*After 9 Prisma migrations\*\*/));

test('regeneration enables native SVG labels at the top level for ERDs', () =>
  assert.match(render(template, snapshot()), /^ {2}htmlLabels: false$/m));

test('regeneration adapts relationship text to the color scheme', () =>
  assert.match(render(template, snapshot()), /\.edgeLabel \.label text .*light-dark\(/));

test('regeneration adapts relationship backgrounds to the color scheme', () =>
  assert.match(render(template, snapshot()), /\.edgeLabel rect\.background .*light-dark\(/));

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

test('a partial key limits only references matching its non-null predicate', () => {
  const catalog = snapshot();
  const child = catalog.tables[1];
  child.unique = [];
  child.columns.push({ name: 'offer_id', type: 'uuid', required: false });
  child.foreign.push({ parent: 'app.firms', fields: ['firm_id', 'offer_id'], uniqueOnMatch: true });
  const edges = render(template, catalog).split('\n').filter(line => line.includes('..'));
  assert.deepEqual(edges, ['    firms ||..o{ members : "firm_id"', '    firms |o..o| members : "offer_id"']);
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

async function fixture(t: TestContext, original = template) {
  const cwd = await mkdtemp(join(tmpdir(), 'erd-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const root = join(cwd, 'docs', 'engineering');
  await mkdir(root, { recursive: true });
  const guide = join(root, 'database.md');
  await writeFile(guide, original);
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

for (const marker of ['<!-- erd:summary -->', '<!-- erd:rules 0 -->', '<!-- /erd:tables -->']) {
  test('refuse a duplicate ' + marker, () =>
    assert.throws(() => render(template + '\n' + marker, snapshot()), /markers/));
}

test('a following code sample cannot close a damaged view during regeneration', async t => {
  const damaged = template.replace('\n```\n', '\n') + '\n## Notes\nPreserve this.\n```\nexample\n```';
  const { run, read } = await fixture(t, damaged);
  assert.equal(run('--write').status, 1, 'the damaged block must be rejected');
  await t.test('the file remains byte-for-byte intact', async () => assert.equal(await read(), damaged));
});
