import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Connector, IpAddressTypes } from '@google-cloud/cloud-sql-connector';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import pg from 'pg';
import { createOperatorServer, type Sender } from './operator-panel.ts';

const staging = {
  origin: 'https://admin.staging.principle.tax',
  project: 'principle-staging-202611',
  instance: 'principle-staging-202611:us-central1:principle-staging-app',
  database: 'principle_staging',
  delivery: 'synthetic-sink',
};
type Binding = { subject: string; email: string; actor: string; user: string; password: string };
type Settings = typeof staging & { audience: string; operators: Binding[]; observerPassword: string };

function requireValid(valid: unknown): asserts valid {
  if (!valid) throw new Error('Operator configuration unavailable');
}

function settings(environment: string | undefined, input: string): Settings {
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
    unique(item.subject, /^accounts\.google\.com:[0-9]{10,30}$/);
    unique(item.email, /^[A-Za-z0-9._+-]+@stara\.co$/);
    unique(item.actor, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
    unique(item.user, /^principle_staging_operator_(primary|backup)$/);
    unique(item.password, /^[!-~]{24,256}$/);
  }
  return config;
}

const keys = createRemoteJWKSet(new URL('https://www.gstatic.com/iap/verify/public_key-jwk'), { timeoutDuration: 4000 });

async function identity(config: Settings, assertion: string, key: JWTVerifyGetKey = keys) {
  const { payload } = await jwtVerify(assertion, key, {
    algorithms: ['ES256'], issuer: 'https://cloud.google.com/iap', audience: config.audience,
    requiredClaims: ['sub', 'email', 'iat', 'exp'], maxTokenAge: '11m',
  });
  return config.operators.find(item => item.subject === payload.sub && item.email === payload.email &&
    payload.aud === config.audience);
}

// A test envelope is accepted only after the restricted staging sink commits.
// No network mail transport or production address selection exists here.
function syntheticSink(observer: pg.Pool): Sender {
  return async offer => {
    if (!/^[^@]+@example\.test$/.test(offer.address)) return { attempt: offer.attempt, verdict: 'failed' };
    const result = await observer.query(
      'SELECT operator_test.receive($1,$2,$3,$4) AS accepted',
      [offer.attempt, offer.firm, offer.invitation, offer.address]);
    return result.rows[0]?.accepted === true ? { attempt: offer.attempt, verdict: 'accepted' } : null;
  };
}

async function principal(config: Settings, principals: Map<string, pg.Pool>, assertion?: string, key?: JWTVerifyGetKey) {
  const actor = assertion && await identity(config, assertion, key);
  if (!actor) return null;
  const db = principals.get(actor.subject);
  const check = await db?.query('SELECT firm_access.operator_binding($1,$2) AS valid', [actor.actor, actor.email]);
  return check?.rows[0]?.valid === true && db ? db : null;
}

async function verifyPrincipal(db: pg.Pool, actor: string, email: string) {
  const check = await db.query(`SELECT firm_access.operator_binding($1,$2)
    AND has_function_privilege('firm_access.operator_queue(bytea)','execute')
    AND has_function_privilege('firm_access.panel_issue(bytea,uuid,uuid,text,text)','execute')
    AND NOT has_function_privilege('firm_access.provision(uuid)','execute')
    AND NOT has_function_privilege('firm_access.observe_initial(uuid,text)','execute')
    AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=session_user::regrole)
    AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname=session_user AND
      (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
    AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname IN ('firm_access','protected_audit','operator_test') AND c.relkind IN ('r','p')
        AND (has_any_column_privilege(c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
          OR has_table_privilege(c.oid,'DELETE,TRUNCATE,TRIGGER,MAINTAIN'))) AS valid`,
    [actor, email]);
  requireValid(check.rows[0]?.valid === true);
}

async function start() {
  requireValid(process.argv.length === 2);
  const port = Number(process.env.PORT ?? '8080');
  requireValid(Number.isInteger(port) && port >= 1024 && port <= 65535);
  const config = settings(process.env.OPERATOR_ENV, await readFile('/var/run/operator/config.json', 'utf8'));
  const connector = new Connector();
  const transport = await connector.getOptions({ instanceConnectionName: config.instance, ipType: IpAddressTypes.PRIVATE });
  const pool = (user: string, password: string) => {
    const client = new pg.Pool({ ...transport, user, password, database: config.database, ssl: false,
      max: 3, connectionTimeoutMillis: 5000, statement_timeout: 5000, query_timeout: 7000 });
    client.on('error', () => console.error('operator.database.unavailable'));
    return client;
  };
  const observer = pool('principle_staging_operator_observer', config.observerPassword);
  const principals = new Map<string, pg.Pool>();
  for (const binding of config.operators) {
    const db = pool(binding.user, binding.password);
    await verifyPrincipal(db, binding.actor, binding.email);
    principals.set(binding.subject, db);
  }
  const ready = await observer.query(`SELECT
    has_function_privilege('operator_test.receive(uuid,uuid,uuid,text)','execute')
    AND has_function_privilege('firm_access.observe_initial(uuid,text)','execute') AS valid`);
  requireValid(ready.rows[0]?.valid === true);
  const server = createOperatorServer({
    origin: config.origin, webRoot: fileURLToPath(new URL('../web/', import.meta.url)),
    observer, send: syntheticSink(observer),
    denied() { console.warn('operator.access.denied'); },
    resolve: (_digest, assertion) => principal(config, principals, assertion),
  });
  server.on('error', () => { console.error('operator.listener.unavailable'); process.exit(1); });
  server.listen(port, '0.0.0.0');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  start().catch(() => { console.error('operator.startup.unavailable'); process.exit(1); });
}

export { principal, settings, syntheticSink, verifyPrincipal };
