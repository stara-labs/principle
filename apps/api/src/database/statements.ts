import { readFile } from 'node:fs/promises';

// Repositories supply fixed names at module load. Only bound values come from requests.
async function loadStatements<Name extends string>(...names: Name[]) {
  const definitions = await Promise.all(names.map(async name => {
    const sql = (await readFile(new URL(name + '.sql', import.meta.url), 'utf8')).trim();
    if (!sql) throw new Error('Missing database operation');
    return [name, sql] as const;
  }));
  return Object.freeze(Object.fromEntries(definitions)) as Readonly<Record<Name, string>>;
}

export { loadStatements };
