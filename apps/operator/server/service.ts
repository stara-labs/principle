import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Connector, IpAddressTypes } from '@google-cloud/cloud-sql-connector';
import { workIdentity, type JWTVerifyGetKey } from './iap.ts';
import pg from 'pg';
import { deliveryAccess, loadPrivilegeChecks, operatorAccess, type DeliveryAccess, type OperatorAccess } from './database/operator.repository.ts';
import { createOperatorServer, type Sender } from './operator-panel.ts';

const staging = {
  origin: 'https://admin.staging.principle.tax',
  project: 'principle-staging-202611',
  instance: 'principle-staging-202611:us-central1:principle-staging-prisma',
  database: 'principle_staging',
  delivery: 'synthetic-sink',
};
type Binding = { subject: string; email: string; actor: string; user: string; password: string };
type Settings = typeof staging & { audience: string; operators: Binding[]; observerPassword: string };

function requireValid(valid: unknown): asserts valid {
  if (!valid) throw new Error('Operator configuration unavailable');
}

function settings(environment: string | undefined, input: string, directory = false): Settings {
  // Never derive a production project, delivery authority or audience from
  // staging config. No production deployment profile has been authorized.
  const config = JSON.parse(input);
  requireValid(environment === 'staging' && config?.environment === environment);
  requireValid(Object.entries(staging).every(([key, value]) => config[key] === value));
  requireValid(typeof config.audience === 'string' &&
    /^\/projects\/819610010044\/global\/backendServices\/[1-9][0-9]{0,19}$/.test(config.audience));
  requireValid(Array.isArray(config.operators) && config.operators.length >= 1 && config.operators.length <= 2);
  const identities = new Set<string>();
  function unique(value: string, rule: RegExp) {
    requireValid(typeof value === 'string' && rule.test(value) && !identities.has(value));
    identities.add(value);
  }
  unique(config.observerPassword, /^[!-~]{24,256}$/);
  for (const item of config.operators) {
    if (item.subject === 'directory') requireValid(directory && item.user === 'principle_staging_operator_backup');
    else unique(item.subject, /^accounts\.google\.com:[0-9]{10,30}$/);
    unique(item.email, /^[A-Za-z0-9._+-]+@stara\.co$/);
    unique(item.actor, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
    unique(item.user, /^principle_staging_operator_(primary|backup)$/);
    unique(item.password, /^[!-~]{24,256}$/);
  }
  return config;
}

// A test envelope is accepted only after the restricted staging sink commits.
// No network mail transport or production address selection exists here.
function syntheticSink(observer: DeliveryAccess): Sender {
  return async offer => {
    if (!/^[^@]+@example\.test$/.test(offer.address)) return { attempt: offer.attempt, verdict: 'failed' };
    return await observer.receive(offer) ? { attempt: offer.attempt, verdict: 'accepted' } : null;
  };
}

async function principal(config: Settings, principals: Map<string, OperatorAccess>, assertion?: string, key?: JWTVerifyGetKey) {
  const work = assertion && await workIdentity(config, assertion, key);
  if (!work) return null;
  const actor = config.operators.find(item => item.email === work.email &&
    (item.subject === work.subject || item.subject === 'directory'));
  if (!actor) return null;
  const db = principals.get(actor.actor);
  if (actor.subject === 'directory' && !await db?.directoryMatches(work.subject, actor.actor, work.email)) return null;
  return db && await db.isBound(actor.actor, actor.email) ? db : null;
}

async function start() {
  requireValid(process.argv.length === 2);
  const port = Number(process.env.PORT ?? '8080');
  requireValid(Number.isInteger(port) && port >= 1024 && port <= 65535);
  const [profile, { verifyPrincipal, verifyObserver }] = await Promise.all([
    readFile('/var/run/operator/config.json', 'utf8'),
    loadPrivilegeChecks(),
  ]);
  requireValid([undefined, 'enabled', 'disabled'].includes(process.env.OPERATOR_DIRECTORY));
  const config = settings(process.env.OPERATOR_ENV, profile, process.env.OPERATOR_DIRECTORY === 'enabled');
  const connector = new Connector();
  const transport = await connector.getOptions({ instanceConnectionName: config.instance, ipType: IpAddressTypes.PRIVATE });
  const pool = (user: string, password: string) => {
    const client = new pg.Pool({ ...transport, user, password, database: config.database, ssl: false,
      max: 3, connectionTimeoutMillis: 5000, statement_timeout: 5000, query_timeout: 7000 });
    client.on('error', () => console.error('operator.database.unavailable'));
    return client;
  };
  const observer = pool('principle_staging_operator_observer', config.observerPassword);
  // At most two named logins and one observer. Never serve a partially checked set.
  const bindings = config.operators.map(binding => ({ binding, db: pool(binding.user, binding.password) }));
  await Promise.all([
    verifyObserver(observer),
    ...bindings.map(({ binding, db }) => verifyPrincipal(db, binding.actor, binding.email)),
  ]);
  const principals = new Map(bindings.map(({ binding, db }) => [binding.actor, operatorAccess(db)]));
  const deliveries = deliveryAccess(observer);
  const server = createOperatorServer({
    directory: process.env.OPERATOR_DIRECTORY === 'enabled',
    origin: config.origin, webRoot: fileURLToPath(new URL('../web/', import.meta.url)),
    observer: deliveries, send: syntheticSink(deliveries),
    denied() { console.warn('operator.access.denied'); },
    controlFailed() { console.error('operator.control.failed'); },
    resolve: (_digest, assertion) => principal(config, principals, assertion),
  });
  server.on('error', () => { console.error('operator.listener.unavailable'); process.exit(1); });
  server.listen(port, '0.0.0.0');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  start().catch(() => { console.error('operator.startup.unavailable'); process.exit(1); });
}

export { principal, settings, syntheticSink };
