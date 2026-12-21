import { performance } from 'node:perf_hooks';
import type { Pool, PoolClient } from 'pg';
import type { CompiledQuery } from 'kysely';
import { createRecordRepository, requiredSchemaVersion, sampleRecordKey } from './database/records.repository.ts';

const databaseDeadlineMs = 750;

async function readOne<Row extends Record<string, unknown>>(pool: Pool, statement: CompiledQuery<Row>) {
  const deadline = performance.now() + databaseDeadlineMs;
  const timedOut = new Error('Database deadline exceeded');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let client: PoolClient | undefined;
  let expired = false;
  let discard = true;

  const clientError = Promise.withResolvers<never>();
  function onClientError(error: Error) {
    discard = true;
    clientError.reject(error);
  }

  function release(destroy: boolean) {
    const acquired = client;
    client = undefined;
    if (!acquired) return;
    try {
      acquired.release(destroy);
    } finally {
      acquired.removeListener('error', onClientError);
    }
  }

  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      expired = true;
      reject(timedOut);
      release(true);
    }, databaseDeadlineMs);
  });

  function checkDeadline() {
    if (expired || performance.now() >= deadline) throw timedOut;
  }

  async function execute() {
    const acquired = await pool.connect();
    client = acquired;
    acquired.on('error', onClientError);
    if (expired || performance.now() >= deadline) {
      release(true);
      throw timedOut;
    }
    await acquired.query('BEGIN READ ONLY');
    // Include pool wait and transaction setup in the remaining query budget.
    const remainingMs = Math.floor(deadline - performance.now());
    if (expired || remainingMs < 1) throw timedOut;
    await acquired.query("SELECT set_config('statement_timeout', $1, true)", [`${remainingMs}ms`]);
    checkDeadline();
    const { rows } = await acquired.query<Row>(statement.sql, [...statement.parameters]);
    checkDeadline();
    await acquired.query('COMMIT');
    checkDeadline();
    discard = false;
    if (rows.length !== 1) throw new Error('Expected one database row');
    return rows[0];
  }

  try {
    return await Promise.race([timeout, clientError.promise, execute()]);
  } finally {
    clearTimeout(timer);
    release(discard);
  }
}

function createDatabase(pool: Pool, closePool?: () => Promise<void>) {
  // An idle connection can fail independently of any request.
  pool.on('error', () => {});

  return {
    ...createRecordRepository(statement => readOne(pool, statement)),
    close: closePool ?? (() => pool.end()),
  };
}

export { createDatabase, databaseDeadlineMs, requiredSchemaVersion, sampleRecordKey };
