import { createServer } from "node:http";
import type { Pool } from "pg";

export function createApp(pool: Pool) {
  return createServer(async (request, response) => {
    response.setHeader("Content-Type", "application/json");
    response.setHeader("Cache-Control", "no-store");

    if (request.method !== "GET") {
      response.setHeader("Allow", "GET");
      response
        .writeHead(405)
        .end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }

    try {
      switch (request.url) {
        case "/ready": {
          const result = await pool.query(
            "SELECT version FROM public.app_migrations WHERE version = 1",
          );
          if (result.rows.length !== 1) {
            throw new Error("Required migration is missing");
          }
          await pool.query("SELECT id, name FROM public.records LIMIT 0");
          response.end(JSON.stringify({ ready: true }));
          break;
        }
        case "/api/records": {
          const result = await pool.query(
            "SELECT id, name FROM public.records ORDER BY id",
          );
          response.end(JSON.stringify(result.rows));
          break;
        }
        default:
          response.writeHead(404).end(JSON.stringify({ error: "Not found" }));
      }
    } catch {
      response
        .writeHead(503)
        .end(JSON.stringify({ error: "Database unavailable" }));
    }
  });
}
