type Table = {
  name: string;
  columns: { name: string; type: string; required: boolean }[];
  primary: string[];
  unique: string[][];
  foreign: { parent: string; fields: string[]; uniqueOnMatch?: boolean }[];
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

function relationships(table: Table, child: string, alias: (key: string) => string) {
  const { columns, primary, unique, foreign } = table;
  const byName = new Map(columns.map(c => [c.name, c]));
  const keys = [primary, ...unique].filter(key => key.length > 0);
  return foreign.map(({ parent, fields, uniqueOnMatch }) => {
    if (!fields.length || fields.some(name => !byName.has(name))) throw new Error('Invalid foreign key.');
    const required = fields.every(name => byName.get(name)?.required);
    const identifying = fields.every(name => primary.includes(name));
    // A partial index can constrain matching references without making the column globally unique.
    const one = uniqueOnMatch === true || keys.some(key => key.every(name => fields.includes(name)));
    const shape = (required ? '||' : '|o') + (identifying ? '--' : '..') + (one ? 'o|' : 'o{');
    return '    ' + alias(parent) + ' ' + shape + ' ' + child + ' : "' + fields.at(-1) + '"';
  });
}

// Keep generated views aligned with the Stara styling in the application guides.
const diagramConfig = `---
config:
  themeCSS: |
    .node .label-container { fill: #9a9aa414; stroke: #80808f; filter: none; }
    .node path[stroke="none"] { fill: #9a9aa414; }
    .node path[fill="none"] { stroke: #80808f; }
    .edgeLabel .label { color-scheme: light dark; fill: #17171b; fill: light-dark(#17171b, #f4f4f6); }
    .edgeLabel rect.background { fill: #e9e9f8; fill: light-dark(#e9e9f8, #292840); rx: 4px; }
  htmlLabels: false
  flowchart:
    htmlLabels: false
---`;

function diagram(tables: Table[], catalog: Map<string, Table>) {
  const lines = [diagramConfig, 'erDiagram'];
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
    edges.push(...relationships(table, child, alias));
  }
  return [...lines, ...edges].join('\n');
}

// Only replace explicitly marked, complete fenced blocks. Never claim an
// unfamiliar table, lose a section or replace the surrounding explanation.
function replaceDiagrams(document: string, tables: Table[]) {
  const lookup = new Map(tables.map(t => [t.name, t]));
  if (lookup.size !== tables.length) throw new Error('Duplicate catalog table.');
  const remaining = new Set(lookup.keys());
  const block = /^(<!-- erd:tables ([a-z0-9_ ]+) -->\n```mermaid\n)(?:[^`\n]*\n)*?^```\n<!-- \/erd:tables -->$/gm;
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
    return start + diagram(group, lookup) + '\n```\n<!-- /erd:tables -->';
  });
  if (!count || count !== document.match(/^<!-- erd:tables/gm)?.length ||
      count !== document.match(/^<!-- \/erd:tables/gm)?.length ||
      count !== document.match(/^```mermaid/gm)?.length) throw new Error('Check the ERD markers and fences.');
  if (remaining.size) {
    for (const key of remaining) key.split('.').forEach(identifier);
    throw new Error('Assign new tables to erd:tables markers: ' + [...remaining].join(', '));
  }

  return rendered;
}

function render(document: string, catalog: Catalog) {
  const { version, tables, rules } = catalog;
  if (!Number.isSafeInteger(version) || version < 1 || !/^[a-f0-9]{64}$/.test(rules) || !tables.length) {
    throw new Error('Incomplete database catalog.');
  }
  const rendered = replaceDiagrams(document, tables);
  const migrated = tables.filter(t => !t.name.startsWith('operator_test.'));
  const links = migrated.reduce((n, t) => n + t.foreign.length, 0);
  const summary = /^<!-- erd:summary -->\n[^\n]*\n<!-- erd:rules [a-f0-9]+ -->$/m;
  if (document.match(/^<!-- erd:summary/gm)?.length !== 1 ||
      document.match(/^<!-- erd:rules/gm)?.length !== 1 || !summary.test(rendered)) {
    throw new Error('Check the ERD summary markers.');
  }
  return rendered.replace(summary, [
    '<!-- erd:summary -->',
    '**Schema through ' + String(version).padStart(3, '0') + '** includes ' +
      migrated.length + ' tables and ' + links + ' foreign keys, including the baseline.',
    '<!-- erd:rules ' + rules + ' -->',
  ].join('\n'));
}

export { render };
export type { Catalog };
