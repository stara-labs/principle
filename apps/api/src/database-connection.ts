import { Connector, IpAddressTypes } from '@google-cloud/cloud-sql-connector';
import pg from 'pg';
import type { PoolConfig } from 'pg';

type DatabaseRole = 'runtime' | 'migrator';
type ConnectorClient = Pick<Connector, 'getOptions' | 'close'>;
type PoolSettings = Pick<PoolConfig, 'max' | 'connectionTimeoutMillis'>;

export async function openDatabasePool(
  databaseUrl: string,
  instanceConnectionName: string | undefined,
  role: DatabaseRole,
  settings: PoolSettings,
  createConnector: () => ConnectorClient = () => new Connector(),
) {
  if (instanceConnectionName === undefined) {
    const pool = new pg.Pool({ connectionString: databaseUrl, ...settings });
    return { pool, close: () => pool.end() };
  }

  // In connector mode DATABASE_URL carries only the DB role and credentials.
  // Reject any URL host or TLS parameters that could change the transport.
  let username: string;
  let password: string;
  try {
    const url = new URL(databaseUrl);
    username = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
    if (url.protocol !== 'postgresql:' || url.host !== 'localhost' ||
        url.pathname !== '/principle_staging' || url.search || url.hash ||
        username !== `principle_staging_${role}` || !password ||
        !/^[a-z][a-z0-9-]*:[a-z0-9-]+:[a-z][a-z0-9-]*$/.test(instanceConnectionName)) {
      throw new Error();
    }
  } catch {
    throw new Error('Invalid private staging database configuration');
  }

  const connector = createConnector();
  try {
    const secured = await connector.getOptions({
      instanceConnectionName,
      ipType: IpAddressTypes.PRIVATE,
    });
    if (typeof secured.stream !== 'function') {
      throw new Error('Cloud SQL connector did not supply a secure transport');
    }
    const pool = new pg.Pool({
      ...secured,
      user: username,
      password,
      database: 'principle_staging',
      // The connector already supplies the authenticated TLS socket.
      // Do not start a second TLS handshake based on PGSSLMODE.
      ssl: false,
      ...settings,
    });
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
  } catch (error) {
    connector.close();
    throw error;
  }
}
