import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Connector, IpAddressTypes } from '@google-cloud/cloud-sql-connector';
import pg from 'pg';
import { issuerAccess, verifyIssuer } from './database/issuer.repository.ts';
import { issuerSettings } from './profile.ts';
import { createIdentityServer } from './server.ts';

async function start() {
  const port = Number(process.env.PORT ?? '8080');
  if (process.argv.length !== 2 || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('Invalid operator identity startup');
  }
  const secret = await readFile('/var/run/operator-identity/config.json', 'utf8');
  if (![undefined, 'enabled', 'disabled'].includes(process.env.OPERATOR_DIRECTORY)) throw new Error('Invalid directory mode');
  const profile = issuerSettings(process.env.OPERATOR_ENV, secret);
  const connector = new Connector();
  const transport = await connector.getOptions({ instanceConnectionName: profile.instance, ipType: IpAddressTypes.PRIVATE });
  const pool = new pg.Pool({
    ...transport, user: 'principle_staging_operator_issuer', password: profile.issuerPassword,
    database: profile.database, ssl: false, max: 3, connectionTimeoutMillis: 5000, statement_timeout: 5000, query_timeout: 7000,
  });
  pool.on('error', () => console.error('operator.identity.database.unavailable'));
  await verifyIssuer(pool);
  const sessions = issuerAccess(pool);
  const server = createIdentityServer({
    directory: process.env.OPERATOR_DIRECTORY === 'enabled' ? sessions.directory : undefined,
    profile, sessions, webRoot: fileURLToPath(new URL('../sign-in/', import.meta.url)),
  });
  server.on('error', () => { console.error('operator.identity.listener.unavailable'); process.exit(1); });
  server.listen(port, '0.0.0.0');
}

start().catch(() => { console.error('operator.identity.startup.unavailable'); process.exit(1); });
