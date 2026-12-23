import { importX509, jwtVerify, type CryptoKey, type JWTPayload } from 'jose';
import { lookupAccount, matchesCurrentAccount, type AccountLookup, type OperatorTenant } from './account.ts';
import type { OperatorBinding } from './profile.ts';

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

function operatorFactor(firebase: unknown, tenantId: string) {
  if (!firebase || typeof firebase !== 'object') return null;
  if (!('tenant' in firebase) || firebase.tenant !== tenantId) return null;
  if (!('sign_in_provider' in firebase) || firebase.sign_in_provider !== 'password') return null;
  if (!('sign_in_second_factor' in firebase) || firebase.sign_in_second_factor !== 'totp') return null;
  if (!('second_factor_identifier' in firebase)) return null;
  const id = firebase.second_factor_identifier;
  return typeof id === 'string' && id.trim() ? id : null;
}

async function verifiedProof(token: string, binding: OperatorBinding, profile: OperatorTenant,
  dependencies: ProofDependencies, signal: AbortSignal) {
  const { project, tenantId } = profile;
  const { uid, email } = binding;
  const { payload } = await jwtVerify(token, ({ alg, kid }) => {
    if (alg !== 'RS256' || !kid || typeof kid !== 'string') throw new Error('Invalid signing key');
    return dependencies.signingKey(kid, signal);
  }, {
    algorithms: ['RS256'], issuer: 'https://securetoken.google.com/' + project, audience: project,
    requiredClaims: ['sub', 'email', 'auth_time', 'iat', 'exp'],
  });
  // Audience must be exactly this project, not an array that includes it.
  if (payload.aud !== project || payload.sub !== uid || payload.email !== email || payload.email_verified !== true) return null;
  const factorId = operatorFactor(payload.firebase, tenantId);
  const window = authenticationWindow(payload);
  if (!window || !factorId || signal.aborted) return null;

  const account = await dependencies.lookup({ project, tenantId }, uid, signal);
  if (!matchesCurrentAccount(account, tenantId, { uid, email, factorId, authTime: window.authTime })) return null;
  // Account lookup can outlast either deadline.
  return !signal.aborted && window.expiresAt > Date.now() / 1000 ? window : null;
}

// The caller first selects one named binding by verified IAP subject and email.
// Keep a single budget across public key retrieval and the private account lookup.
async function verifyOperatorProof(token: string, binding: OperatorBinding, profile: OperatorTenant,
  dependencies: ProofDependencies = { signingKey, lookup: lookupAccount }) {
  const controller = new AbortController();
  const timeout = new Promise<null>(resolve => {
    controller.signal.addEventListener('abort', () => resolve(null), { once: true });
  });
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    return await Promise.race([verifiedProof(token, binding, profile, dependencies, controller.signal), timeout]);
  } catch {
    // Token, network and provider exceptions may contain private data.
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export { verifyOperatorProof };
export type { ProofDependencies };
