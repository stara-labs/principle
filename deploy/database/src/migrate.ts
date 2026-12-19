import { migrate } from './migration-runner.ts';
import { openDatabasePool, PrivateDatabaseStartupError } from '../../../apps/api/src/database-connection.ts';
import { seed } from './seed-demo.ts';

const action = process.argv[2];
const connectionString = process.env.DATABASE_URL;
if (!connectionString || (action !== 'migrate' && action !== 'migrate-staff' && action !== 'migrate-onboarding' && action !== 'seed')) {
  console.error('Set DATABASE_URL and choose migrate or seed.');
  process.exitCode = 1;
} else {
  let connection: Awaited<ReturnType<typeof openDatabasePool>> | undefined;
  try {
    connection = await openDatabasePool(connectionString, process.env.CLOUD_SQL_INSTANCE, 'migrator', {
      connectionTimeoutMillis: 2_000,
    });
    await (action === 'seed' ? seed(connection.pool) : migrate(connection.pool, action === 'migrate-onboarding' ? 'onboarding' : action === 'migrate-staff'));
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
