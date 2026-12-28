import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import type { Pool } from 'pg';

const run = promisify(execFile);
const loginNames = [
  'principle_integration_migrator', 'principle_staging_runtime',
  'principle_staff_issuer', 'principle_staff_observer', 'principle_staff_sender',
] as const;
type LoginName = typeof loginNames[number];
type Database = 'principle_integration' | 'invite_test';

// Only the verified fixture administrator creates these shared cluster roles.
// Use a local migrator because the staging login is bound to one database.
async function createDeployment(cluster: Pool, connection: string) {
  const credentials = new Map<LoginName, string>();
  for (const name of loginNames) {
    const password = randomUUID();
    await cluster.query("CREATE ROLE " + name + " LOGIN PASSWORD '" + password + "'");
    credentials.set(name, password);
  }
  await cluster.query(`
    CREATE ROLE principle_access_owner NOLOGIN;
    CREATE ROLE principle_audit_owner NOLOGIN;
    GRANT principle_access_owner, principle_audit_owner TO principle_integration_migrator
      WITH INHERIT FALSE, SET TRUE`);

  function url(name: LoginName, database: Database) {
    const endpoint = new URL(connection);
    endpoint.pathname = '/' + database;
    endpoint.username = name;
    endpoint.password = credentials.get(name)!;
    return endpoint.href;
  }

  async function prepare(db: Pool, database: Database) {
    await db.query(`
      GRANT CREATE ON SCHEMA public TO principle_integration_migrator;
      GRANT CREATE ON DATABASE ${database} TO principle_access_owner, principle_audit_owner`);
  }

  async function deploy(database: Database, action: 'migrate' | 'seed') {
    await run(process.execPath, ['deploy/database/src/migrate.ts', action], {
      env: { PATH: process.env.PATH, DATABASE_URL: url('principle_integration_migrator', database) },
      timeout: 60_000,
    });
  }
  return { prepare, deploy, url };
}

type Deployment = Awaited<ReturnType<typeof createDeployment>>;

export { createDeployment };
export type { Deployment, LoginName };
