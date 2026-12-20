import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';

type Table = {
  name: string;
  columns: { name: string; type: string; required: boolean }[];
  primary: string[];
  unique: string[][];
  foreign: { parent: string; fields: string[] }[];
};

type Catalog = { version: number; rules: string; tables: Table[] };

function identifier(value: string) {
  if (!/^[a-z][a-z0-9_]*$/.test(value)) throw new Error('Unsupported ERD identifier.');
  return value;
}

function columnType(value: string) {
  const type = value.replace('timestamp with time zone', 'timestamptz')
    .replace('timestamp without time zone', 'timestamp').replaceAll(' ', '_');
  if (!/^[a-z][a-z0-9_]*(?:\(\d+\))?(?:\[\])?$/.test(type)) {
    throw new Error('Add a Mermaid mapping for the new PostgreSQL type.');
  }
  return type;
}

function diagram(tables: Table[], catalog: Map<string, Table>) {
  const lines = ['erDiagram'];
  const edges: string[] = [];
  const aliases = new Map<string, string>();
  function alias(key: string) {
    if (!catalog.has(key)) throw new Error('Missing ERD parent table.');
    const [schema, name, ...extra] = key.split('.');
    if (extra.length || !schema || !name) throw new Error('Expected a qualified table name.');
    identifier(schema);
    identifier(name);
    if (aliases.has(name) && aliases.get(name) !== key) {
      throw new Error('Ambiguous table name in one ERD view. Split the view or qualify its aliases.');
    }
    aliases.set(name, key);
    return name;
  }

  for (const table of tables) {
    const child = alias(table.name);
    const { columns, primary, unique, foreign } = table;
    const byName = new Map(columns.map(c => [c.name, c]));
    const keys = [primary, ...unique].filter(key => key.length > 0);
    lines.push('    ' + child + ' {');
    for (const { name, type, required } of columns) {
      const tags = [
        primary.includes(name) && 'PK',
        foreign.some(f => f.fields.includes(name)) && 'FK',
        unique.some(key => key.length === 1 && key[0] === name) && 'UK',
      ].filter(Boolean).join(', ');
      lines.push('        ' + columnType(type) + ' ' + identifier(name) +
        (tags ? ' ' + tags : '') + (required ? '' : ' "nullable"'));
    }
    lines.push('    }');
    for (const { parent, fields } of foreign) {
      if (!fields.length || fields.some(name => !byName.has(name))) throw new Error('Invalid foreign key.');
      const required = fields.every(name => byName.get(name)?.required);
      const identifying = fields.every(name => primary.includes(name));
      // Any unconditional unique subset also makes the full child tuple unique.
      const one = keys.some(key => key.every(name => fields.includes(name)));
      const shape = (required ? '||' : '|o') + (identifying ? '--' : '..') + (one ? 'o|' : 'o{');
      edges.push('    ' + alias(parent) + ' ' + shape + ' ' + child + ' : "' + fields.at(-1) + '"');
    }
  }
  return [...lines, ...edges].join('\n');
}

// Only replace explicitly marked, complete fenced blocks. Never claim an
// unfamiliar table, lose a section or replace the surrounding explanation.
function render(document: string, catalog: Catalog) {
  const { version, tables, rules } = catalog;
  if (!Number.isSafeInteger(version) || version < 1 || !/^[a-f0-9]{64}$/.test(rules) || !tables.length) {
    throw new Error('Incomplete database catalog.');
  }
  const lookup = new Map(tables.map(t => [t.name, t]));
  if (lookup.size !== tables.length) throw new Error('Duplicate catalog table.');
  const remaining = new Set(lookup.keys());
  const block = /^(<!-- erd:tables ([a-z0-9_ ]+) -->\n```mermaid\n)(?:[^`\n]*\n)*?^```$/gm;
  let count = 0;
  const rendered = document.replace(block, (_, start: string, layout: string) => {
    const [schema, ...names] = layout.split(' ');
    if (!names.length) throw new Error('Empty ERD layout.');
    count++;
    const group = names.map(name => {
      const key = schema + '.' + name;
      const table = lookup.get(key);
      if (!table || !remaining.delete(key)) throw new Error('Unknown or repeated ERD table: ' + key);
      return table;
    });
    return start + diagram(group, lookup) + '\n```';
  });
  if (!count || count !== document.match(/^<!-- erd:tables/gm)?.length ||
      count !== document.match(/^```mermaid/gm)?.length) throw new Error('Check the ERD markers and fences.');
  if (remaining.size) {
    for (const key of remaining) key.split('.').forEach(identifier);
    throw new Error('Assign new tables to erd:tables markers: ' + [...remaining].join(', '));
  }

  const migrated = tables.filter(t => !t.name.startsWith('operator_test.'));
  const links = migrated.reduce((n, t) => n + t.foreign.length, 0);
  const summary = /^<!-- erd:summary -->\n[^\n]*\n<!-- erd:rules [a-f0-9]+ -->$/gm;
  if (rendered.match(summary)?.length !== 1) throw new Error('Check the ERD summary markers.');
  return rendered.replace(summary, [
    '<!-- erd:summary -->',
    '**Onboarding through ' + String(version).padStart(3, '0') + '** includes ' +
      migrated.length + ' tables and ' + links + ' foreign keys, including the baseline.',
    '<!-- erd:rules ' + rules + ' -->',
  ].join('\n'));
}

async function main() {
  const mode = process.argv[2];
  if (process.argv.length !== 3 || !['--check', '--write'].includes(mode)) {
    throw new Error('Choose --check or --write.');
  }
  const path = 'docs/engineering/database.md';
  const [original, input] = await Promise.all([readFile(path, 'utf8'), text(process.stdin)]);
  let catalog: Catalog;
  try {
    catalog = JSON.parse(input);
  } catch {
    throw new Error('Invalid database catalog.');
  }
  const updated = render(original, catalog);
  if (updated === original) {
    console.log('Database diagrams match the disposable PostgreSQL catalog.');
    return;
  }
  if (mode === '--check') {
    throw new Error('Database diagrams or constraints changed. Run npm run db:erd, review the prose and commit ' + path);
  }
  const temp = path + '.' + process.pid + '.tmp';
  await writeFile(temp, updated, { flag: 'wx' });
  try {
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
  console.log('Updated ' + path + '. Review the surrounding explanations before committing.');
}

if (import.meta.main) await main();

export { render };
export type { Catalog, Table };
