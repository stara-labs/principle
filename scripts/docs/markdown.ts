import { marked } from 'marked';
import { posix as path } from 'node:path';
import type { Snapshot } from './snapshot.ts';

function prose(markdown: string) {
  return markdown.replace(/^```[^\n]*\n[\s\S]*?^```[ \t]*$/gm, '').replace(/`[^`\n]*`/g, '');
}

function headings(markdown: string) {
  const anchors = new Set<string>();
  const visible = markdown.replace(/^```[^\n]*\n[\s\S]*?^```[ \t]*$/gm, '');
  for (const match of visible.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    const slug = match[1].trim().toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '').replaceAll(' ', '-');
    let value = slug;
    for (let i = 1; anchors.has(value); i++) value = slug + '-' + i;
    anchors.add(value);
  }
  return anchors;
}

function relativeLinks(markdown: string) {
  const visible = prose(markdown);
  const inline = [...visible.matchAll(/\]\(([^)\n]+)\)/g)].map(match => match[1]);
  const references = [...visible.matchAll(/^\[[^\]]+\]:\s+(\S+)/gm)].map(match => match[1]);
  return [...inline, ...references]
    .map(dest => dest.replace(/^<(.+)>$/, '$1'))
    .filter(dest => !/^(?:[a-z][a-z+.-]*:|\/\/)/i.test(dest));
}

function checkLinks(file: string, repo: Snapshot, issues: string[]) {
  const targets = new Set<string>();
  const markdown = repo.text.get(file) ?? '';
  for (const link of relativeLinks(markdown)) {
    const [raw, fragment] = link.split('#');
    const relative = decodeURIComponent(raw.split('?')[0]);
    const target = relative ? path.join(path.dirname(file), relative).replace(/\/$/, '') : file;
    const directory = [...repo.files].some(name => name.startsWith(target + '/'));
    const guide = directory ? target + '/README.md' : target;
    if (!directory && !repo.files.has(target)) {
      issues.push(`${file} — missing link target ${link}`);
    } else if (fragment && guide.endsWith('.md') &&
        !headings(repo.text.get(guide) ?? '').has(decodeURIComponent(fragment))) {
      issues.push(`${file} — missing heading ${link}`);
    }
    targets.add(target);
  }
  return targets;
}

const markdownFile = /\.(?:md|mdx|markdown|mdown|mkd)$/i;
const mermaidFile = /\.(?:mmd|mermaid)$/i;

function mermaidBlocks(markdown: string) {
  const blocks: string[] = [];
  if (!/mermaid/i.test(markdown)) return blocks;
  // Walk actual code fences, including lists and blockquotes. A sample nested
  // in a longer code fence is literal text, not a rendered diagram.
  marked.walkTokens(marked.lexer(markdown), token => {
    if (token.type === 'code' && /^mermaid(?:\s|$)/i.test(token.lang ?? '')) blocks.push(token.text);
  });
  return blocks;
}

function diagramParts(source: string) {
  const block = source.replace(/\r\n?/g, '\n').trim();
  const config = block.match(/^---\n[\s\S]*?\n---(?=\n)/)?.[0] ?? '';
  return { config, body: block.slice(config.length).trim() };
}

function diagrams(markdown: string) {
  return mermaidBlocks(markdown).map(source => diagramParts(source).body);
}

export { checkLinks, diagrams, diagramParts, markdownFile, mermaidBlocks, mermaidFile };
