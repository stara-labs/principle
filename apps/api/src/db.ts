import { performance } from 'node:perf_hooks';
import type { Pool, PoolClient } from 'pg';
import type { CompiledQuery } from 'kysely';
import { createRecordRepository, requiredSchemaVersion, sampleRecordKey } from './database/records.repository.ts';

const databaseDeadlineMs = 750;

function createDatabase(pool: Pool, closePool?: () => Promise<void>) {
  // An idle connection can fail independently of any request.
  pool.on('error', () => {});

  async function readOne<Row extends Record<string, unknown>>(statement: CompiledQuery<Row>) {
    const deadline = performance.now() + databaseDeadlineMs;
    const timedOut = new Error('Database deadline exceeded');
    let timer: ReturnType<typeof setTimeout> | undefined;
    let client: PoolClient | undefined;
    let expired = false;
    let discard = true;

    let rejectClientError: (error: Error) => void = () => {};
    const clientError = new Promise<never>((_, reject) => {
      rejectClientError = reject;
    });

    function onClientError(error: Error) {
      discard = true;
      rejectClientError(error);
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

    try {
      return await Promise.race([
        timeout,
        clientError,
        (async () => {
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
          if (expired || performance.now() >= deadline) throw timedOut;
          const { rows } = await acquired.query<Row>(statement.sql, [...statement.parameters]);
          if (expired || performance.now() >= deadline) throw timedOut;
          await acquired.query('COMMIT');
          if (expired || performance.now() >= deadline) throw timedOut;
          discard = false;
          if (rows.length !== 1) throw new Error('Expected one database row');
          return rows[0];
        })(),
      ]);
    } finally {
      clearTimeout(timer);
      release(discard);
    }
  }

  return {
    ...createRecordRepository(readOne),
    close: closePool ?? (() => pool.end()),
  };
}

export { createDatabase, databaseDeadlineMs, requiredSchemaVersion, sampleRecordKey };
