import { readFile } from 'node:fs/promises';
import { Connector, IpAddressTypes } from '@google-cloud/cloud-sql-connector';
import pg from 'pg';
import { accountStore } from './accounts.repository.ts';
import { providers } from './providers.ts';
import { accountServer } from './server.ts';

function validSettings(config: Record<string, unknown>) {
  const { audience, tenantId, resendKey, password } = config;
  return typeof audience === 'string' && /^\/projects\/819610010044\/global\/backendServices\/[1-9][0-9]{0,19}$/.test(audience)
    && typeof tenantId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(tenantId)
    && typeof resendKey === 'string' && /^re_[!-~]{16,255}$/.test(resendKey)
    && typeof password === 'string' && /^[!-~]{24,256}$/.test(password)
    && config.sender === 'operators@notify.staging.principle.tax';
}

async function start() {
  const origin = 'https://admin.staging.principle.tax';
  const project = 'principle-staging-202611';
  const instanceConnectionName = project + ':us-central1:principle-staging-prisma';
  const config = JSON.parse(await readFile('/var/run/operator-accounts/config.json','utf8'));
  const port = Number(process.env.PORT ?? '8080');
  if (process.env.OPERATOR_ENV !== 'staging' || config.environment !== 'staging' || config.project !== project ||
      !Number.isInteger(port) || port < 1024 || port > 65535 || !validSettings(config)) {
    throw new Error('Invalid staging configuration');
  }
  const connector = new Connector();
  const options = await connector.getOptions({ instanceConnectionName, ipType: IpAddressTypes.PRIVATE });
  const pool = new pg.Pool({ ...options, user: 'principle_staging_accounts', password: config.password,
    database: 'principle_staging', ssl: false, max: 3, connectionTimeoutMillis: 5000, statement_timeout: 5000 });
  pool.on('error', () => console.error('operator.accounts.database.unavailable'));
  const server = accountServer({
    origin, audience: config.audience, domain: 'stara.co', webRoot: '/operator/directory',
    provider: providers({ ...config, origin }), change: await accountStore(pool),
  });
  server.listen(port, '0.0.0.0');
}

start().catch(() => { console.error('operator.accounts.startup.unavailable'); process.exit(1); });
