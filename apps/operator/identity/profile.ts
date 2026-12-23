type OperatorBinding = {
  subject: string;
  email: string;
  actor: string;
  user: string;
  uid: string;
};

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

function validateOperators(operators: OperatorBinding[]) {
  requireValid(Array.isArray(operators) && operators.length >= 1 && operators.length <= 2);
  const seen = new Set<string>();
  for (const operator of operators) {
    requireValid(Object.keys(operator).length === 5);
    field(operator.subject, /^accounts\.google\.com:[0-9]{10,30}$/);
    field(operator.email, /^[A-Za-z0-9._+-]+@stara\.co$/);
    field(operator.actor, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
    field(operator.user, /^principle_staging_operator_(primary|backup)$/);
    field(operator.uid, /^[A-Za-z0-9_-]{1,128}$/);
    for (const [key, value] of Object.entries(operator)) {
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

export { issuerSettings };
export type { OperatorBinding, Profile };
