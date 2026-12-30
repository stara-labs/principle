type OperatorBinding = {
  subject: string;
  email: string;
  actor: string;
  user: string;
  uid: string;
  setupExpiresAt?: number;
  enrollmentDeadline?: number;
};

const lastUtcSecond = Date.parse('9999-12-31T23:59:59Z') / 1000;

const staging = {
  environment: 'staging',
  origin: 'https://admin.staging.principle.tax',
  project: 'principle-staging-202611',
  instance: 'principle-staging-202611:us-central1:principle-staging-prisma',
  database: 'principle_staging',
};

type Profile = typeof staging & {
  audience: string;
  tenantId: string;
  apiKey: string;
  issuerPassword: string;
  operators: OperatorBinding[];
};

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new Error('Operator identity configuration unavailable');
}

function field(value: unknown, rule: RegExp): asserts value is string {
  requireValid(typeof value === 'string' && rule.test(value));
}

// A pinned deadline never restarts when the issuer scales or a page reloads.
function activeSetupExpiry(operator: OperatorBinding, authenticatedAt?: number) {
  const end = operator.setupExpiresAt;
  if (end === undefined) return undefined;
  const start = end - 15 * 60;
  const now = Date.now() / 1000;
  if (now < start || now >= end) return undefined;
  if (authenticatedAt !== undefined && authenticatedAt < start) return undefined;
  return end;
}

function validateOperators(operators: OperatorBinding[]) {
  requireValid(Array.isArray(operators) && operators.length >= 1 && operators.length <= 2);
  // One approved enrollment window per issuer revision, bound to its named operator.
  requireValid(operators.filter(operator => operator?.setupExpiresAt !== undefined).length <= 1);
  const seen = new Set<string>();
  for (const operator of operators) {
    const { setupExpiresAt, ...identity } = operator;
    requireValid(Object.keys(identity).length === 5);
    if (setupExpiresAt !== undefined) {
      // Unix seconds, bounded to a four-digit UTC year. Reject millisecond timestamps.
      requireValid(Number.isSafeInteger(setupExpiresAt) && setupExpiresAt > 0 && setupExpiresAt <= lastUtcSecond);
    }
    field(operator.subject, /^accounts\.google\.com:[0-9]{10,30}$/);
    field(operator.email, /^[A-Za-z0-9._+-]+@stara\.co$/);
    field(operator.actor, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
    field(operator.user, /^principle_staging_operator_(primary|backup)$/);
    field(operator.uid, /^[A-Za-z0-9_-]{1,128}$/);
    for (const [key, value] of Object.entries(identity)) {
      requireValid(typeof value === 'string');
      const id = key + '=' + value.toLowerCase();
      requireValid(!seen.has(id));
      seen.add(id);
    }
  }
}

function issuerSettings(environment: string | undefined, input: string): Profile {
  const config = JSON.parse(input);
  requireValid(environment === staging.environment);
  requireValid(Object.entries(staging).every(([key, value]) => config?.[key] === value));
  requireValid(Object.keys(config).length === Object.keys(staging).length + 5);
  field(config.audience, /^\/projects\/819610010044\/global\/backendServices\/[1-9][0-9]{0,19}$/);
  field(config.tenantId, /^[a-zA-Z0-9_-]{1,64}$/);
  field(config.apiKey, /^AIza[A-Za-z0-9_-]{35}$/);
  field(config.issuerPassword, /^[!-~]{24,256}$/);
  requireValid(config.apiKey !== config.issuerPassword);
  validateOperators(config.operators);
  return config;
}

export { activeSetupExpiry, issuerSettings };
export type { OperatorBinding, Profile };
