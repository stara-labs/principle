import { performance } from 'node:perf_hooks';
import type { Pool, PoolClient, QueryResultRow } from 'pg';

export const databaseDeadlineMs = 750;
export const requiredSchemaVersion = 1;
export const sampleRecordKey = 'sample-return';

export function createDatabase(pool: Pool, closePool?: () => Promise<void>) {
  // An idle connection can fail independently of any request.
  pool.on('error', () => {});

  async function read<Row extends QueryResultRow>(sql: string, values: unknown[]) {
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
          const { rows: [row] } = await acquired.query<Row>(sql, values);
          if (expired || performance.now() >= deadline) throw timedOut;
          await acquired.query('COMMIT');
          if (expired || performance.now() >= deadline) throw timedOut;
          discard = false;
          return row;
        })(),
      ]);
    } finally {
      clearTimeout(timer);
      release(discard);
    }
  }

  function assertMigrated(row: { migrated: boolean }) {
    if (!row.migrated) throw new Error('Required database migration is missing');
  }

  return {
    async checkReadiness() {
      const row = await read<{ migrated: boolean }>(`
        SELECT EXISTS (
          SELECT 1 FROM public.schema_migrations WHERE version = $1
        ) AS migrated
      `, [requiredSchemaVersion]);
      assertMigrated(row);
    },
    async readSample() {
      const row = await read<{ migrated: boolean; key: string | null; label: string | null }>(`
        SELECT migration.version IS NOT NULL AS migrated, record.key, record.label
        FROM (VALUES ($1::integer)) AS required(version)
        LEFT JOIN public.schema_migrations AS migration USING (version)
        LEFT JOIN public.synthetic_records AS record ON record.key = $2
      `, [requiredSchemaVersion, sampleRecordKey]);
      assertMigrated(row);
      return row.key === null ? null : { key: row.key, label: row.label };
    },
    close: closePool ?? (() => pool.end()),
  };
}
