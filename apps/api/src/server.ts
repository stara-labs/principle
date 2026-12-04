import { createServer } from "node:http";
import type { ServerResponse } from "node:http";
import type { Pool } from "pg";
import { findDemoRecord, isRecordKey } from "./records.ts";

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(body));
}

export function createApi(pool: Pool) {
  return createServer(async (request, response) => {
    if (request.method !== "GET") {
      response.setHeader("Allow", "GET");
      return json(response, 405, { error: "Method not allowed" });
    }

    const path = request.url?.split("?", 1)[0] ?? "";
    try {
      if (path === "/health/ready") {
        await pool.query("SELECT key, label FROM demo_records LIMIT 0");
        const { rows } = await pool.query<{ version: number }>(
          "SELECT version FROM app_migrations WHERE version = 1",
        );
        return rows.length
          ? json(response, 200, { status: "ready" })
          : json(response, 503, { error: "Database unavailable" });
      }

      const prefix = "/api/records/";
      if (path.startsWith(prefix)) {
        const key = path.slice(prefix.length);
        if (!isRecordKey(key)) {
          return json(response, 400, { error: "Invalid record key" });
        }
        const record = await findDemoRecord(pool, key);
        return record
          ? json(response, 200, record)
          : json(response, 404, { error: "Record not found" });
      }
      return json(response, 404, { error: "Route not found" });
    } catch {
      return json(response, 503, { error: "Database unavailable" });
    }
  });
}
