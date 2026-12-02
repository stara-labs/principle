import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { openDatabase } from "../../../apps/api/src/database.js";
import { createApp } from "../../../apps/api/src/server.js";

const databaseUrl = "postgresql://postgres@db:5432/principle";
const apiUrl = "http://127.0.0.1:3000";

test("serves seeded records and accepts only read requests", async () => {
  const ready = await fetch(`${apiUrl}/ready`);
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { ready: true });

  const records = await fetch(`${apiUrl}/api/records`);
  assert.equal(records.status, 200);
  assert.deepEqual(await records.json(), [{ id: 1, name: "Synthetic practice" }]);

  const write = await fetch(`${apiUrl}/api/records`, { method: "POST" });
  assert.equal(write.status, 405);
});

test("fails readiness with a reachable database that has no application schema", async () => {
  assert.equal(process.env.DATABASE_URL, databaseUrl);
  const owner = openDatabase(databaseUrl);
  const emptyDatabase = "principle_integration_empty";
  try {
    await owner.query(`CREATE DATABASE ${emptyDatabase}`);
    const connection = new URL(databaseUrl);
    connection.pathname = `/${emptyDatabase}`;
    const empty = openDatabase(connection.href);
    const server = createApp(empty);
    try {
      await empty.query("SELECT 1");
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      assert.ok(address && typeof address === "object");
      const response = await fetch(`http://127.0.0.1:${address.port}/ready`);
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { error: "Database unavailable" });
    } finally {
      server.close();
      await empty.end();
      await owner.query(`DROP DATABASE ${emptyDatabase}`);
    }
  } finally {
    await owner.end();
  }
});
