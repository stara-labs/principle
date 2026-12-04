import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import pg from "pg";
import { createApi } from "../../../apps/api/src/server.ts";

const connection = {
  host: "db",
  user: "principle_local",
  connectionTimeoutMillis: 1500,
  statement_timeout: 1500,
  query_timeout: 2000,
};

test("the Compose API reads only valid record keys from the migrated fixture", async () => {
  const origin = "http://127.0.0.1:3000";
  const known = await fetch(`${origin}/api/records/sample-return`);
  assert.equal(known.status, 200);
  assert.deepEqual(await known.json(), {
    key: "sample-return",
    label: "Synthetic sample return",
  });
  const missing = await fetch(`${origin}/api/records/unknown`);
  assert.equal(missing.status, 404);
  const invalid = await fetch(`${origin}/api/records/invalid_key`);
  assert.equal(invalid.status, 400);
});

test("a reachable disposable database without app relations yields 503", async () => {
  const pool = new pg.Pool({
    ...connection,
    database: "postgres",
    options: "-c default_transaction_read_only=on",
  });
  try {
    const { rows } = await pool.query(`
      SELECT current_database() AS database,
             current_setting('transaction_read_only') AS read_only,
             count(*)::integer AS app_relations
      FROM pg_catalog.pg_class
      WHERE relname IN ('app_migrations', 'demo_records')
    `);
    assert.deepEqual(rows, [
      { database: "postgres", read_only: "on", app_relations: 0 },
    ]);

    const api = createApi(pool).listen(0, "127.0.0.1");
    try {
      await once(api, "listening");
      const response = await fetch(
        `http://127.0.0.1:${api.address().port}/health/ready`,
        { signal: AbortSignal.timeout(5000) },
      );
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), {
        error: "Database unavailable",
      });
    } finally {
      await new Promise((resolve, reject) => {
        api.close((error) => (error ? reject(error) : resolve()));
      });
    }
  } finally {
    await pool.end();
  }
});
