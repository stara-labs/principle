import type { Pool } from "pg";

const migrations = [
  {
    version: 1,
    sql: `
      CREATE TABLE demo_records (key text PRIMARY KEY, label text NOT NULL);
      INSERT INTO demo_records (key, label) VALUES
        ('sample-return', 'Synthetic sample return'),
        ('sample-extension', 'Synthetic sample extension');
    `,
  },
];

export async function migrate(pool: Pool) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(41010)");
    await client.query(`
      CREATE TABLE IF NOT EXISTS app_migrations (version integer PRIMARY KEY)
    `);
    const { rows } = await client.query<{ version: number }>(
      "SELECT version FROM app_migrations",
    );
    const applied = new Set(rows.map(({ version }) => version));
    for (const { version, sql } of migrations) {
      if (applied.has(version)) continue;
      await client.query(sql);
      await client.query("INSERT INTO app_migrations (version) VALUES ($1)", [
        version,
      ]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
