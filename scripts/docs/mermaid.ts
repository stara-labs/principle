import { diagramParts, markdownFile, mermaidBlocks, mermaidFile } from './markdown.ts';
import {
  databaseConfig, defaultClass, entryClass, flowConfig, relationshipConfig, sequenceConfig, tableConfig,
} from './mermaid-styles.ts';
import type { Snapshot } from './snapshot.ts';

function endpointIds(part: string) {
  // Separate grouped endpoints without splitting ampersands in node labels.
  const nodes = part.replace(/\[[^\]]*\]|\([^)]*\)|\{[^}]*\}/g, '');
  return nodes.split('&').flatMap(node => node.trim().match(/^[\w-]+/)?.[0] ?? []);
}

function flowEntries(lines: string[]) {
  const sources = new Set<string>();
  const targets = new Set<string>();
  for (const line of lines) {
    const parts = line.split(/(?:-->|==>|-\.->)(?:\s*\|[^|]*\|)?/);
    if (parts.length < 2) continue;
    // Each interior group in a chain is both a source and a target.
    for (const [index, part] of parts.entries()) {
      for (const id of endpointIds(part)) {
        if (index > 0) targets.add(id);
        if (index < parts.length - 1) sources.add(id);
      }
    }
  }
  const starts = [...sources].filter(id => !targets.has(id));
  return { starts, sources };
}

function checkFlow(config: string, lines: string[]) {
  // Ignore arrows inside quoted node labels and handle chained edges.
  const statements = lines.map(line => line.replace(/"[^"]*"/g, ''))
    .flatMap(line => line.split(';')).map(part => part.trim());
  const labels = statements.some(line => />\s*\||(?:--|==|-\.)\s+\S/.test(line));
  const allowed = [flowConfig(true), flowConfig(true, 400)];
  if (!labels) allowed.push(flowConfig(false), flowConfig(false, 400));
  if (!allowed.includes(config)) {
    return 'copy the flowchart config from apps/api/README.md, including SVG labels and edge contrast';
  }
  const definitions = lines.filter(line => /^classDef\b/.test(line));
  if (definitions.length !== 2 || !definitions.includes(defaultClass) || !definitions.includes(entryClass)) {
    return 'copy the default and entry classDef lines from apps/api/README.md';
  }
  return checkEntries(statements, lines);
}

function checkEntries(statements: string[], lines: string[]) {
  const { starts, sources } = flowEntries(statements);
  const assignments = lines.filter(line => /^class\b/.test(line));
  const names = assignments[0]?.match(/^class\s+([\w,-]+)\s+entry$/)?.[1].split(',');
  if (assignments.length !== 1 || !names) return 'use one class <start IDs> entry line';
  if (!starts.length) {
    if (names.length !== 1 || !sources.has(names[0])) return 'choose one existing entry node for a cycle';
    return;
  }
  if (names.length !== starts.length || starts.some(id => !names.includes(id))) {
    return 'mark the starting nodes with class ' + starts.join(',') + ' entry';
  }
}

function checkErd(config: string, lines: string[]) {
  if (config === databaseConfig) return;
  const tables = lines.some(line => /^(?:[\w-]+|"[^"]+")(?:\s*\[[^\]]*\])?\s*\{/.test(line));
  const relationships = lines.some(line => /--|\.\./.test(line));
  if (tables && !relationships && config === tableConfig) return;
  if (!tables && relationships && config === relationshipConfig) return;
  return 'copy the native SVG table and adaptive relationship styles from docs/engineering/database.md';
}

function styleProblem(source: string) {
  const { config, body } = diagramParts(source);
  const lines = body.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('%%'));
  if (source.includes('%%{') || lines.some(line => /(?:^|;)\s*(?:style|linkStyle)\s|:::|;\s*class(?:Def)?\s/.test(line))) {
    return 'remove Mermaid overrides and use the shared styles';
  }
  const kind = lines[0]?.split(/\s/)[0];
  if (kind === 'flowchart') return checkFlow(config, lines);
  if (lines.some(line => /^class(?:Def)?\s/.test(line))) return 'remove custom class overrides';
  if (kind === 'erDiagram') return checkErd(config, lines);
  if (kind === 'sequenceDiagram') {
    if (lines.some(line => /^(?:rect\s|box\s+(?!transparent\b))/i.test(line))) return 'remove custom sequence backgrounds';
    if (config !== sequenceConfig) return 'copy the actor and lifeline styles from apps/operator/web/src/README.md';
    return;
  }
  return 'add a reviewed style for this diagram type or use flowchart, erDiagram or sequenceDiagram';
}

function checkMermaidStyles(repo: Snapshot) {
  const issues: string[] = [];
  for (const [file, text] of repo.text) {
    if (!markdownFile.test(file) && !mermaidFile.test(file)) continue;
    const blocks = mermaidFile.test(file) ? [text] : mermaidBlocks(text);
    blocks.forEach((source, index) => {
      const problem = styleProblem(source);
      if (problem) issues.push(`${file} — Mermaid #${index + 1} (Stara): ${problem}.`);
    });
  }
  return issues;
}

export { checkMermaidStyles };
