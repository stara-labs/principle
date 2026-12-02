import { migrate, openDatabase } from "./database.js";
import { createApp } from "./server.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is required");
}

const pool = openDatabase(connectionString);
pool.on("error", () => console.error("An idle database connection closed"));

try {
  await migrate(pool);
  createApp(pool).listen(3000, "0.0.0.0");
} catch (error) {
  await pool.end();
  throw error;
}
