import { identifier } from './database/identifier.ts';

const instance = 'principle-staging-202611:us-central1:principle-staging-prisma';
const origin = 'https://staging.principle.tax';
const project = 'principle-staging-202611';
const roles = ['verifier', 'home', 'issuer', 'sender', 'observer', 'manager', 'notices'] as const;
type Role = typeof roles[number];
type CustomerProfile = {
  browserKey: string;
  firms: { id: string; tenant: string }[];
  passwords: Record<Role, string>;
};

function requireSetting(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid customer configuration');
}

// Only this private mount can select the staging firms. No production profile,
// unrestricted tenant scope or network mail transport is supported.
function customerProfile(raw: string, target: string | undefined): CustomerProfile {
  const config = JSON.parse(raw);
  requireSetting(config && Object.keys(config).every(key =>
    ['instance', 'origin', 'project', 'delivery', 'browserKey', 'firms', 'passwords'].includes(key)));
  requireSetting(target === instance && config?.instance === instance && config.origin === origin);
  requireSetting(config.project === project && config.delivery === 'synthetic-sink');
  requireSetting(typeof config.browserKey === 'string' && /^AIza[A-Za-z0-9_-]{35}$/.test(config.browserKey));
  requireSetting(Array.isArray(config.firms) && config.firms.length > 0 && config.firms.length <= 2);
  const firms = new Set<string>();
  const tenants = new Set<string>();
  for (const firm of config.firms) {
    requireSetting(firm && Object.keys(firm).length === 2);
    requireSetting(identifier(firm?.id) && !firms.has(firm.id));
    requireSetting(typeof firm.tenant === 'string' && /^[A-Za-z0-9-]{1,128}$/.test(firm.tenant) && !tenants.has(firm.tenant));
    firms.add(firm.id);
    tenants.add(firm.tenant);
  }
  const passwords = new Set<string>();
  requireSetting(Object.keys(config.passwords).length === roles.length);
  for (const role of roles) {
    const password = config.passwords[role];
    requireSetting(typeof password === 'string' && /^[!-~]{24,256}$/.test(password) && !passwords.has(password));
    passwords.add(password);
  }
  return config;
}

export { customerProfile, instance, origin, project, roles };
export type { CustomerProfile, Role };
