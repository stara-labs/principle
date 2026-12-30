import { readFile } from 'node:fs/promises';
import { Connector, IpAddressTypes } from '@google-cloud/cloud-sql-connector';
import pg from 'pg';
import { customerProfile, instance, origin, project, roles, type CustomerProfile, type Role } from './customer-config.ts';
import { acceptStaffHandoff, verifyCustomerBindings, verifyCustomerLogin } from './database/customer.repository.ts';
import { onboardingRoutes } from './onboarding.ts';

type CustomerPools = Record<Role, pg.Pool>;

async function workloadToken(signal: AbortSignal) {
  const response = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
    signal, headers: { 'Metadata-Flavor': 'Google' }, redirect: 'error', cache: 'no-store',
  });
  if (!response.ok || response.headers.get('metadata-flavor') !== 'Google') throw new Error('Identity unavailable');
  const data = await response.json();
  if (data?.token_type !== 'Bearer' || typeof data.access_token !== 'string') throw new Error('Identity unavailable');
  return data.access_token;
}

function reserved(email: string) {
  return /^[^@\s]+@example\.test$/.test(email);
}

function customerRoutes(config: Pick<CustomerProfile, 'browserKey' | 'firms'>, pools: CustomerPools,
  webRoot: string, site = origin) {
  const scope = config.firms.map(firm => firm.id);
  const { issuer, sender, observer, manager, notices, verifier, home } = pools;
  return onboardingRoutes({
    origin: site, project, webRoot, browserKey: config.browserKey, verifier, home,
    accessToken: workloadToken, permittedTenants: config.firms.map(firm => firm.tenant),
    features: { organization: true, managed: true, staffInvitations: scope, memberEntry: scope, membershipManagement: scope },
    signal: event => console.info(event),
    staff: {
      issuer, observer, permittedAddress: reserved,
      async send(email, reference, actionId) {
        if (!reserved(email)) return 'failed';
        return acceptStaffHandoff(sender, email, reference, actionId);
      },
    },
    // The protected notice ledger itself is the staging sink. Only its
    // committed receipt can report acceptance. There is no external delivery.
    memberLifecycle: { manager, noticeObserver: notices, notify: 'protected-staging-sink' },
  });
}

async function stagingCustomer(webRoot: string | undefined, target: string | undefined) {
  if (!webRoot) throw new Error('Customer assets required');
  const config = customerProfile(await readFile('/var/run/customer/config.json', 'utf8'), target);
  const connector = new Connector();
  const pools = {} as CustomerPools;
  async function close() {
    await Promise.allSettled(Object.values(pools).map(pool => pool.end()));
    connector.close();
  }
  const transport = await connector.getOptions({ instanceConnectionName: instance, ipType: IpAddressTypes.PRIVATE });
  if (typeof transport.stream !== 'function') throw new Error('Private connection required');
  try {
    await Promise.all(roles.map(async role => {
      const user = 'principle_staging_customer_' + role;
      const pool = new pg.Pool({ ...transport, database: 'principle_staging', user, password: config.passwords[role],
        ssl: false, max: 2, connectionTimeoutMillis: 5000, statement_timeout: 5000, query_timeout: 7000 });
      pool.on('error', () => console.error('customer.database.unavailable'));
      pools[role] = pool;
      await verifyCustomerLogin(pool, user);
    }));
    await verifyCustomerBindings(pools.verifier, project, config.firms);
    return { routes: customerRoutes(config, pools, webRoot), close };
  } catch (error) {
    await close();
    throw error;
  }
}

export { customerRoutes, stagingCustomer, workloadToken };
