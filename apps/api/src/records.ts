import type { Pool } from "pg";

export async function findDemoRecord(pool: Pool, key: string) {
  const { rows } = await pool.query<{ key: string; label: string }>(
    "SELECT key, label FROM demo_records WHERE key = $1",
    [key],
  );
  return rows[0] ?? null;
}

export function isRecordKey(key: string) {
  return /^[a-z][a-z0-9-]{0,63}$/.test(key);
}
