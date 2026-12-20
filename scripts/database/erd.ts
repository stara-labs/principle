import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { render, type Catalog } from './render.ts';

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

await main();
