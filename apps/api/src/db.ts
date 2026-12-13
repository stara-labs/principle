import { performance } from 'node:perf_hooks';
import pg from 'pg';
import type { Pool, PoolClient } from 'pg';

export const databaseDeadlineMs = 750;
export const sampleRecordKey = 'sample-return';

export function createDatabase(source: string | Pool, closePool?: () => Promise<void>) {
  const pool = typeof source === 'string' ? new pg.Pool({
    connectionString: source,
    max: 4,
    connectionTimeoutMillis: databaseDeadlineMs,
  }) : source;
  // An idle connection can fail independently of any request.
  pool.on('error', () => {});

  return {
    async readSample() {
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
            const { rows: [row] } = await acquired.query<{
              migrated: boolean;
              key: string | null;
              label: string | null;
            }>(`
              SELECT migration.version IS NOT NULL AS migrated, record.key, record.label
              FROM (VALUES (1)) AS required(version)
              LEFT JOIN public.schema_migrations AS migration USING (version)
              LEFT JOIN public.synthetic_records AS record ON record.key = $1
            `, [sampleRecordKey]);
            if (expired || performance.now() >= deadline) throw timedOut;
            await acquired.query('COMMIT');
            if (expired || performance.now() >= deadline) throw timedOut;
            discard = false;
            if (!row.migrated) throw new Error('Required database migration is missing');
            return row.key === null ? null : { key: row.key, label: row.label };
          })(),
        ]);
      } finally {
        clearTimeout(timer);
        release(discard);
      }
    },
    close: closePool ?? (() => pool.end()),
  };
}
