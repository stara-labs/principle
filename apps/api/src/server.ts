import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { createApp } from './app.ts';
import type { Example } from './app.ts';

const pool = new pg.Pool({ connectionTimeoutMillis: 2000, query_timeout: 2000 });
pool.on('error', () => console.error('An idle database connection failed'));

try {
  const migration = await readFile(new URL('./001-examples.sql', import.meta.url), 'utf8');
  await pool.query(migration);
  createApp({
    check: () => pool.query('SELECT 1'),
    listExamples: async () => (await pool.query<Example>(
      'SELECT id, name FROM examples ORDER BY id'
    )).rows
  }).listen(8080, process.env.APP_HOST ?? '127.0.0.1');
} catch {
  console.error('Could not initialize the example database');
  await pool.end();
  process.exitCode = 1;
}
