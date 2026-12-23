import { setTimeout as delay } from 'node:timers/promises';
import { Connector, IpAddressTypes } from '@google-cloud/cloud-sql-connector';
import pg from 'pg';
import type { PoolConfig } from 'pg';

type DatabaseRole = 'runtime' | 'migrator';
type ConnectorClient = Pick<Connector, 'getOptions' | 'close'>;
type PoolSettings = Pick<PoolConfig, 'max' | 'connectionTimeoutMillis'>;
const privateStartupBudgetMs = 100_000;
const retryableNetworkCodes = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT',
]);

type StartupStage = 'connector metadata' | 'PostgreSQL login';

class PrivateDatabaseStartupError extends Error {
  constructor(stage: StartupStage, reason: 'deadline exceeded' | 'failed') {
    super(`${stage}: ${reason}`);
  }
}

function isRetryableConnectionError(error: unknown) {
  if (!(error instanceof Error)) return false;
  const { code } = error as NodeJS.ErrnoException;
  // pg-pool emits the second case when it destroys an unpublished timed-out socket.
  return (code !== undefined && retryableNetworkCodes.has(code)) ||
    error.message === 'Connection terminated due to connection timeout';
}

async function verifyLogin(config: PoolConfig, signal: AbortSignal, retryMs: number) {
  // Use a disposable pool so startup gets longer connection attempts without
  // changing the production pool's request or acquisition deadlines.
  const pool = new pg.Pool({ ...config, max: 1, connectionTimeoutMillis: 5_000 });
  pool.on('error', () => {});
  try {
    while (true) {
      signal.throwIfAborted();
      try {
        // Acquiring a client proves authenticated PostgreSQL login without
        // touching the schema that a later migration creates.
        const client = await pool.connect();
        client.release(true);
        signal.throwIfAborted();
        return;
      } catch (error) {
        if (!isRetryableConnectionError(error)) throw error;
        await delay(retryMs, undefined, { signal });
      }
    }
  } finally {
    await pool.end();
  }
}

function privateCredentials(databaseUrl: string, instance: string, role: DatabaseRole) {
  // In connector mode DATABASE_URL carries only the DB role and credentials.
  // Reject any URL host or TLS parameters that could change the transport.
  try {
    const url = new URL(databaseUrl);
    const username = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    if (url.protocol !== 'postgresql:' || url.host !== 'localhost' ||
        url.pathname !== '/principle_staging' || url.search || url.hash ||
        username !== `principle_staging_${role}` || !password ||
        !/^[a-z][a-z0-9-]*:[a-z0-9-]+:[a-z][a-z0-9-]*$/.test(instance)) {
      throw new Error();
    }
    return { username, password };
  } catch {
    throw new Error('Invalid private staging database configuration');
  }
}

function connectedPool(config: PoolConfig, connector: ConnectorClient) {
  const pool = new pg.Pool(config);
  return {
    pool,
    async close() {
      try {
        await pool.end();
      } finally {
        connector.close();
      }
    },
  };
}

async function openDatabasePool(
  databaseUrl: string,
  instanceConnectionName: string | undefined,
  role: DatabaseRole,
  settings: PoolSettings,
  createConnector: () => ConnectorClient = () => new Connector(),
  startup = { budgetMs: privateStartupBudgetMs, retryMs: 500 },
) {
  if (instanceConnectionName === undefined) {
    const pool = new pg.Pool({ connectionString: databaseUrl, ...settings });
    return { pool, close: () => pool.end() };
  }

  const { username, password } = privateCredentials(databaseUrl, instanceConnectionName, role);
  const connector = createConnector();
  const abort = new AbortController();
  let stage: StartupStage = 'connector metadata';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let metadataLoaded = false;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new PrivateDatabaseStartupError(stage, 'deadline exceeded');
      reject(error);
      abort.abort(error);
    }, startup.budgetMs);
  });

  async function login(instanceConnectionName: string) {
    const secured = await connector.getOptions({
      instanceConnectionName,
      ipType: IpAddressTypes.PRIVATE,
    });
    // getOptions cannot be aborted. Close any late successful SDK result;
    // don't call close on a pending/rejected SDK cache entry.
    if (abort.signal.aborted) {
      connector.close();
      abort.signal.throwIfAborted();
    }
    metadataLoaded = true;
    if (typeof secured.stream !== 'function') throw new Error();
    const config: PoolConfig = {
      ...secured,
      user: username,
      password,
      database: 'principle_staging',
      // The connector already supplies the authenticated TLS socket.
      ssl: false,
      ...settings,
    };
    stage = 'PostgreSQL login';
    await verifyLogin(config, abort.signal, startup.retryMs);
    return config;
  }

  try {
    const config = await Promise.race([deadline, login(instanceConnectionName)]);
    return connectedPool(config, connector);
  } catch (error) {
    if (metadataLoaded) connector.close();
    throw error instanceof PrivateDatabaseStartupError
      ? error : new PrivateDatabaseStartupError(stage, 'failed');
  } finally {
    clearTimeout(timer);
  }
}

export { openDatabasePool, privateCredentials, PrivateDatabaseStartupError };
