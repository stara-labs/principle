import { performance } from 'node:perf_hooks';
import pg from 'pg';
import type { PoolClient } from 'pg';

export const databaseDeadlineMs = 750;
export const sampleRecordKey = 'sample-return';

export function createDatabase(connectionString: string) {
  const pool = new pg.Pool({
    connectionString,
    max: 4,
    connectionTimeoutMillis: databaseDeadlineMs,
  });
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

      function release(destroy: boolean) {
        const acquired = client;
        client = undefined;
        acquired?.release(destroy);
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
          (async () => {
            const acquired = await pool.connect();
            if (expired || performance.now() >= deadline) {
              acquired.release(true);
              throw timedOut;
            }
            client = acquired;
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
    close: () => pool.end(),
  };
}
