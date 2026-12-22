import { realpathSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { posix as path } from 'node:path';
import { text } from 'node:stream/consumers';
import { pathToFileURL } from 'node:url';
import type { Catalog } from '../database/render.ts';
import { checkMermaidStyles } from './mermaid.ts';
import { checkRelationships, schema } from './relationships.ts';
import { folders, generate, inventory, moduleFile } from './inventory.ts';
import { checkLinks, diagrams } from './markdown.ts';
import { snapshot, type Snapshot } from './snapshot.ts';

function checkInventory(file: string, files: string[], targets: Set<string>, issues: string[]) {
  for (const entry of files) {
    if (entry.endsWith('/.terraform.lock.hcl')) continue;
    if (targets.has(entry) || targets.has(entry + '/README.md')) continue;
    issues.push(`${file} — add a local link explaining ${entry}.`);
  }
}

function checkDiagrams(file: string, files: string[], repo: Snapshot, targets: Set<string>, issues: string[]) {
  const markdown = repo.text.get(file) ?? '';
  const charts = diagrams(markdown);
  const flows = charts.filter(chart => /^(?:flowchart|sequenceDiagram)\b/.test(chart) && chart.includes('->'));
  const erds = charts.filter(chart => /^erDiagram\b/.test(chart) && /\{|[|.]-?[-.]/.test(chart));
  if (files.some(source => moduleFile.test(source) || source.endsWith('.tf')) && !flows.length) {
    issues.push(`${file} — add a Mermaid flowchart or sequence diagram for the code.`);
  }
  const sql = files.filter(source => source.endsWith('.sql'));
  for (const source of sql) {
    if (!charts.some(chart => chart.includes(path.basename(source)))) {
      issues.push(`${file} — name ${path.basename(source)} in a diagram showing its role.`);
    }
  }
  const relational = file.endsWith('/database/README.md') ||
    sql.some(source => file.startsWith('apps/') || /create\s+table/i.test(repo.text.get(source) ?? ''));
  if (relational && (!erds.length || !targets.has(schema))) {
    issues.push(`${file} — add an ERD of the SQL dependencies and link the generated database reference.`);
  }
}

function validate(repo: Snapshot, directories: Map<string, string[]>, catalog?: Catalog) {
  const issues = checkMermaidStyles(repo);
  for (const [folder, files] of directories) {
    const file = folder + '/README.md';
    if (!repo.text.has(file)) {
      issues.push(`${file} — add a guide for this tracked directory.`);
      continue;
    }
    // The protected address workflow watches the entire address directory.
    // Document its source from the parent without changing that root.
    const guide = folder === 'infra/staging-edge-ip' ? 'infra/README.md' : file;
    const children = [...directories.keys()].filter(child => path.dirname(child) === folder);
    const links = checkLinks(file, repo, issues);
    const targets = guide === file ? links : checkLinks(guide, repo, issues);
    checkInventory(guide, [...files, ...children], targets, issues);
    checkDiagrams(guide, files, repo, targets, issues);
    issues.push(...checkRelationships(file, repo.text.get(file) ?? '', repo.text.get(schema) ?? '', catalog));
  }
  return issues;
}

async function writeInventory(contents: string) {
  const temp = inventory + '.' + process.pid + '.tmp';
  await writeFile(temp, contents, { flag: 'wx' });
  try {
    await rename(temp, inventory);
  } finally {
    await rm(temp, { force: true });
  }
}

async function main(mode: string) {
  if (process.argv.length > 3 || !['--write', '--check', '--staged', '--catalog'].includes(mode)) {
    throw new Error('Choose --write, --check or --staged.');
  }
  const repo = await snapshot(mode === '--staged');
  const directories = folders(repo.files);
  const catalog = mode === '--catalog' ? JSON.parse(await text(process.stdin)) : undefined;
  const issues = validate(repo, directories, catalog);
  const expected = generate(directories, repo);
  if (repo.text.get(inventory) !== expected) {
    if (mode === '--write') {
      await writeInventory(expected);
      console.log(`Updated ${inventory}. Review and stage the changes.`);
    } else {
      issues.push(`${inventory} — stale or missing. Run npm run docs:generate, review and stage it.`);
    }
  }
  if (issues.length) throw new Error(issues.join('\n'));
  console.log(`Checked ${directories.size} directory guides and the source inventory.`);
}

// import.meta.main is unavailable on Node 24.0 and 24.1.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv[2] ?? '--check').catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

export { validate };
