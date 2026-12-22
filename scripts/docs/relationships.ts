import type { Catalog } from '../database/render.ts';
import { diagrams } from './markdown.ts';

const schema = 'docs/engineering/database.md';
const relation = /^(\w+)\s+(\S+)\s+(\w+)\s*:\s*"([\w, ]+)"$/;

function edges(markdown: string) {
  const charts = diagrams(markdown).filter(chart => chart.startsWith('erDiagram'));
  return charts.flatMap(chart => chart.split('\n'))
    .map(line => line.trim()).filter(line => /(?:--|\.\.)/.test(line));
}

// The canonical diagram labels a composite key by its final column. Only the
// catalog from the disposable database contains the full ordered field list.
function checkRelationships(file: string, markdown: string, reference: string, catalog?: Catalog) {
  const known = new Set(edges(reference));
  const issues = [];
  for (const edge of edges(markdown)) {
    const match = relation.exec(edge);
    if (!match) {
      issues.push(`${file} — use a quoted column list for each ERD relationship.`);
      continue;
    }
    const [, parent, shape, child, columns] = match;
    const last = columns.split(', ').at(-1);
    if (!known.has(`${parent} ${shape} ${child} : "${last}"`)) {
      issues.push(`${file} — check ${parent} → ${child} against ${schema}.`);
    } else if (catalog && !hasKey(catalog, parent, child, columns)) {
      issues.push(`${file} — ${child} does not reference ${parent} through (${columns}).`);
    }
  }
  return issues;
}

function hasKey(catalog: Catalog, parent: string, child: string, columns: string) {
  const matches = catalog.tables.filter(table => table.name.endsWith('.' + child));
  return matches.length === 1 && matches[0].foreign.some(key =>
    key.parent.endsWith('.' + parent) && key.fields.join(', ') === columns);
}

export { checkRelationships, schema };
