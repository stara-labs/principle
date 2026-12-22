import { migrate } from './migration-runner.ts';
import { openDatabasePool, PrivateDatabaseStartupError } from '../../../apps/api/src/database-connection.ts';
import { seed } from './seed-demo.ts';

function parseAction(action: string | undefined) {
  switch (action) {
    case 'migrate': return false;
    case 'migrate-staff': return true;
    case 'migrate-onboarding': return 'onboarding';
    case 'migrate-members': return 'members';
    case 'migrate-lifecycle': return 'lifecycle';
    case 'migrate-features': return 'features';
    case 'migrate-restoration': return 'restoration';
    case 'seed': return 'seed';
  }
}

const action = process.argv[2];
const operation = parseAction(action);
const connectionString = process.env.DATABASE_URL;
if (!connectionString || operation === undefined) {
  console.error('Set DATABASE_URL and choose migrate or seed.');
  process.exitCode = 1;
} else {
  let connection: Awaited<ReturnType<typeof openDatabasePool>> | undefined;
  try {
    connection = await openDatabasePool(connectionString, process.env.CLOUD_SQL_INSTANCE, 'migrator', {
      connectionTimeoutMillis: 2_000,
    });
    if (operation === 'seed') await seed(connection.pool);
    else await migrate(connection.pool, operation);
  } catch (error) {
    if (error instanceof PrivateDatabaseStartupError) {
      process.stderr.write(`Database ${action} startup failed (${error.message}).\n`, () => process.exit(1));
    } else {
      console.error(`Database ${action} failed.`);
      process.exitCode = 1;
    }
  } finally {
    await connection?.close();
  }
}
