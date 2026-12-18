import type { Pool } from 'pg';

export async function seed(pool: Pool) {
  await pool.query(`
    INSERT INTO public.synthetic_records (key, label) VALUES ($1, $2)
    ON CONFLICT (key) DO NOTHING
  `, ['sample-return', 'Sample return']);
}
