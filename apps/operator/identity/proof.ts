import { importX509, jwtVerify, type CryptoKey, type JWTPayload } from 'jose';
import { lookupAccount, matchesCurrentAccount, type AccountLookup, type Authentication, type OperatorTenant } from './account.ts';
import { activeSetupExpiry, type OperatorBinding } from './profile.ts';

type Purpose = Authentication['purpose'];
type ProofDependencies = {
  signingKey: (kid: string, signal: AbortSignal) => Promise<CryptoKey>;
  lookup: AccountLookup;
};

const certificates = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const maxAuthenticationAgeSeconds = 300;
const maxTokenLifetimeSeconds = 3600;

async function signingKey(kid: string, signal: AbortSignal) {
  const response = await fetch(certificates, { redirect: 'error', signal });
  if (!response.ok) throw new Error('Signing keys unavailable');
  const keys = await response.json();
  if (!Object.hasOwn(keys, kid) || typeof keys[kid] !== 'string') throw new Error('Unknown signing key');
  return importX509(keys[kid], 'RS256');
}

function timestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function authenticationWindow({ auth_time: authTime, iat, exp }: JWTPayload) {
  if (!timestamp(authTime) || !timestamp(iat) || !timestamp(exp)) return null;
  if (authTime > iat || iat > Date.now() / 1000 || iat >= exp) return null;
  if (exp - iat > maxTokenLifetimeSeconds) return null;
  const expiresAt = Math.min(exp, authTime + maxAuthenticationAgeSeconds);
  return expiresAt > Date.now() / 1000 ? { authTime, expiresAt } : null;
}

function passwordClaims(firebase: unknown, tenantId: string): firebase is Record<string, unknown> {
  if (!firebase || typeof firebase !== 'object' || Array.isArray(firebase)) return false;
  if (!('tenant' in firebase) || firebase.tenant !== tenantId) return false;
  return 'sign_in_provider' in firebase && firebase.sign_in_provider === 'password';
}

function authenticationFor(firebase: unknown, tenantId: string, purpose: Purpose): Authentication | null {
  if (!passwordClaims(firebase, tenantId)) return null;
  if (purpose === 'setup') {
    if ('sign_in_second_factor' in firebase || 'second_factor_identifier' in firebase) return null;
    return { purpose };
  }
  if (firebase.sign_in_second_factor !== 'totp') return null;
  const id = firebase.second_factor_identifier;
  if (typeof id !== 'string' || !id.trim()) return null;
  return { purpose, factorId: id };
}

function matchesOperator(payload: JWTPayload, binding: OperatorBinding, project: string) {
  // Audience must be exactly this project, not an array that includes it.
  return payload.aud === project && payload.sub === binding.uid &&
    payload.email === binding.email && payload.email_verified === true;
}

async function verifiedProof(token: string, binding: OperatorBinding, profile: OperatorTenant,
  purpose: Purpose, dependencies: ProofDependencies, signal: AbortSignal) {
  const { project, tenantId } = profile;
  const { uid, email } = binding;
  const { payload } = await jwtVerify(token, ({ alg, kid }) => {
    if (alg !== 'RS256' || !kid || typeof kid !== 'string') throw new Error('Invalid signing key');
    return dependencies.signingKey(kid, signal);
  }, {
    algorithms: ['RS256'], issuer: 'https://securetoken.google.com/' + project, audience: project,
    requiredClaims: ['sub', 'email', 'auth_time', 'iat', 'exp'],
  });
  if (!matchesOperator(payload, binding, project)) return null;
  const authentication = authenticationFor(payload.firebase, tenantId, purpose);
  const window = authenticationWindow(payload);
  if (!window || !authentication || signal.aborted) return null;
  const { authTime } = window;
  if (purpose === 'setup' && !activeSetupExpiry(binding, authTime)) return null;

  const account = await dependencies.lookup({ project, tenantId }, uid, signal);
  if (!matchesCurrentAccount(account, tenantId, { uid, email, authentication, authTime,
    enrollmentDeadline: binding.enrollmentDeadline })) return null;
  // Never approve setup or a session from a decision that expired during the read.
  if (purpose === 'setup' && !activeSetupExpiry(binding, authTime)) return null;
  return !signal.aborted && window.expiresAt > Date.now() / 1000 ? window : null;
}

// The caller first selects one named binding by verified IAP subject and email.
// Keep a single budget across public key retrieval and the private account lookup.
async function verifyFor(purpose: Purpose, token: string, binding: OperatorBinding, profile: OperatorTenant,
  dependencies: ProofDependencies = { signingKey, lookup: lookupAccount }) {
  const controller = new AbortController();
  const timeout = new Promise<null>(resolve => {
    controller.signal.addEventListener('abort', () => resolve(null), { once: true });
  });
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    return await Promise.race([verifiedProof(token, binding, profile, purpose, dependencies, controller.signal), timeout]);
  } catch {
    // Token, network and provider exceptions may contain private data.
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function verifyOperatorProof(token: string, binding: OperatorBinding, profile: OperatorTenant, dependencies?: ProofDependencies) {
  return verifyFor('session', token, binding, profile, dependencies);
}

// Setup returns only permission to proceed. It never supplies a session lifetime.
async function verifySetupProof(token: string, binding: OperatorBinding, profile: OperatorTenant, dependencies?: ProofDependencies) {
  if (!activeSetupExpiry(binding)) return false;
  return await verifyFor('setup', token, binding, profile, dependencies) !== null;
}

export { verifyOperatorProof, verifySetupProof };
export type { ProofDependencies };
