import pg from "pg";
import { migrate } from "./migrate.ts";
import { createApi } from "./server.ts";

const pool = new pg.Pool({
  connectionTimeoutMillis: 1500,
  query_timeout: 2000,
  statement_timeout: 1500,
});
pool.on("error", () => console.error("An idle database connection closed"));

try {
  await migrate(pool);
  const api = createApi(pool);
  api.listen(3000, "0.0.0.0");
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      api.close(() => void pool.end());
    });
  }
} catch {
  console.error("Application database startup failed");
  await pool.end();
  process.exitCode = 1;
}
