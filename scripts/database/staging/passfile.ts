import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

const migrator = 'principle_staging_migrator';
const runtime = 'principle_staging_runtime';
type Login = { host: string; user: string; password: string };

async function privateFile(path: string) {
  // Validate and read one descriptor. Reject links, special files and shared access.
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o7777) !== 0o600 ||
        info.nlink !== 1 || info.size > 16384) throw new Error('Private file required');
    return new TextDecoder('utf-8', { fatal: true }).decode(await file.readFile());
  } finally {
    await file.close();
  }
}

function login(lines: string[], host: string, port: number, user: string): Login {
  const prefix = [host, port, 'principle_staging', user, ''].join(':');
  const matches = lines.filter(line => line.startsWith(prefix));
  if (matches.length !== 1) throw new Error('One scoped password required');
  const value = matches[0].slice(prefix.length);
  // Strict PostgreSQL passfile subset. Only colon and backslash may be escaped.
  if (!/^(?:[^:\\\r\n\0]|\\[:\\])+$/.test(value)) throw new Error('Invalid password field');
  return { host, user, password: value.replace(/\\([:\\])/g, '$1') };
}

async function scopedLogins(owner: string, port: number) {
  const { PGHOST: host, PGPASSFILE: path } = process.env;
  if (Object.keys(process.env).some(key => key.startsWith('PG') && !['PGHOST', 'PGPASSFILE'].includes(key))) {
    throw new Error('Unexpected database setting');
  }
  if (!path || !isAbsolute(path) || !host || (host !== '127.0.0.1' && !isAbsolute(host)) ||
      /[:\\*\r\n]/.test(host)) throw new Error('Approved local connection required');

  return parseLogins(await privateFile(path), host, port, owner);
}

function parseOwner(contents: string, host: string, port: number, owner: string) {
  return login([contents.replace(/\r?\n$/, '')], host, port, owner);
}

function parseLogins(contents: string, host: string, port: number, owner: string) {
  // Resolve every login before connecting. No wildcards, duplicates, unused rows
  // or implicit pgpass lookup (which can print sensitive paths on stderr).
  const lines = contents.replace(/\r?\n$/, '').split(/\r?\n/);
  if (lines.length !== 3) throw new Error('Expected three logins');
  const logins = {
    owner: login(lines, host, port, owner),
    migrator: login(lines, host, port, migrator),
    runtime: login(lines, host, port, runtime),
  };
  if (new Set(Object.values(logins).map(entry => entry.password)).size !== 3) {
    throw new Error('Separate passwords required');
  }
  return logins;
}

export { migrator, runtime, scopedLogins, parseLogins, parseOwner };
export type { Login };
