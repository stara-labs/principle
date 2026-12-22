import { execFileSync } from 'node:child_process';
import { lstat, readFile } from 'node:fs/promises';
import { markdownFile, mermaidFile } from './markdown.ts';

type Snapshot = { files: Set<string>; text: Map<string, string> };

function git(args: string[], input?: string) {
  return execFileSync('git', args, { input, maxBuffer: 32 * 1024 * 1024 });
}

function entries() {
  const tracked = new Map<string, string>();
  // Materialize exactly what Git would commit. This creates tree objects
  // without staging edits and omits intent-to-add placeholders (git add -N).
  const tree = git(['write-tree']).toString().trim();
  const records = git(['ls-tree', '-rz', tree]).toString().split('\0');
  for (const record of records) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    const [mode, , oid] = record.slice(0, tab).split(' ');
    const path = record.slice(tab + 1);
    if (!mode.startsWith('100') && /^(apps|infra)\//.test(path)) {
      throw new Error(`Expected a regular tracked file at ${path}.`);
    }
    tracked.set(path, oid);
  }
  return tracked;
}

// Read by object ID in one process. Never interpolate paths into Git syntax or
// substitute working tree content for a partially staged file.
function stagedText(files: string[], index: Map<string, string>) {
  const input = files.map(path => index.get(path)).join('\n') + '\n';
  const objects = git(['cat-file', '--batch'], input);
  let offset = 0;
  const text = new Map<string, string>();
  for (const path of files) {
    const end = objects.indexOf(10, offset);
    const [oid, kind, size] = objects.toString('ascii', offset, end).split(' ');
    if (oid !== index.get(path) || kind !== 'blob') throw new Error(`Cannot read staged ${path}.`);
    // Git reports bytes, including any multi-byte Markdown characters.
    offset = end + 1 + Number(size);
    text.set(path, objects.toString('utf8', end + 1, offset));
    offset++;
  }
  return text;
}

async function workingText(files: string[]) {
  const contents = await Promise.all(files.map(async path => {
    if (!(await lstat(path)).isFile()) throw new Error(`Expected a regular file at ${path}.`);
    return [path, await readFile(path, 'utf8')] as const;
  }));
  return new Map(contents);
}

async function snapshot(staged: boolean): Promise<Snapshot> {
  const index = entries();
  const files = new Set(index.keys());
  const sources = [...files].filter(path =>
    markdownFile.test(path) || mermaidFile.test(path) || /^(apps|infra)\/.*\.(?:[cm]?[tj]sx?|sql)$/.test(path));
  const text = staged ? stagedText(sources, index) : await workingText(sources);
  return { files, text };
}

export { snapshot };
export type { Snapshot };
