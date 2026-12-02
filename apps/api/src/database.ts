import { Pool } from "pg";

export function openDatabase(connectionString: string) {
  return new Pool({
    connectionString,
    connectionTimeoutMillis: 2000,
    query_timeout: 2500,
  });
}

export async function migrate(pool: Pool) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(817422)");
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.app_migrations (
        version integer PRIMARY KEY
      );
    `);
    const applied = await client.query(
      "SELECT version FROM public.app_migrations WHERE version = 1",
    );
    if (applied.rows.length === 0) {
      await client.query(`
        CREATE TABLE public.records (
          id integer PRIMARY KEY,
          name text NOT NULL
        );
        INSERT INTO public.records (id, name) VALUES (1, 'Synthetic practice');
        INSERT INTO public.app_migrations (version) VALUES (1);
      `);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
