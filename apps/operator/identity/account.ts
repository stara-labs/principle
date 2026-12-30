import type { Profile } from './profile.ts';

type OperatorTenant = Pick<Profile, 'project' | 'tenantId'>;
type AccountLookup = (profile: OperatorTenant, uid: string, signal: AbortSignal) => Promise<unknown>;
type Authentication = { purpose: 'setup' } | { purpose: 'session'; factorId: string };
type AccountProof = { enrollmentDeadline?: number; uid: string; email: string; authentication: Authentication; authTime: number };

const metadata = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';
const accounts = 'https://identitytoolkit.googleapis.com/v1/projects/';

// The attached service identity needs firebaseauth.users.get. No browser token
// or request-controlled origin, project, or tenant is used for this lookup.
const lookupAccount: AccountLookup = async ({ project, tenantId }, uid, signal) => {
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) || !/^[A-Za-z0-9_-]{1,128}$/.test(tenantId)) return null;
  const request = { signal, redirect: 'error', cache: 'no-store' } as const;
  const credentials = await fetch(metadata, { ...request, headers: { 'Metadata-Flavor': 'Google' } });
  if (!credentials.ok) return null;
  const grant = await credentials.json();
  if (grant?.token_type !== 'Bearer' || typeof grant.access_token !== 'string' || !grant.access_token) return null;
  const response = await fetch(accounts + project + '/tenants/' + tenantId + '/accounts:lookup', {
    ...request, method: 'POST',
    headers: { authorization: 'Bearer ' + grant.access_token, 'content-type': 'application/json' },
    body: JSON.stringify({ localId: [uid] }),
  });
  return response.ok ? response.json() : null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function enrolledBeforeLogin(value: unknown, authTime: number) {
  // Google emits UTC RFC3339 timestamps with up to nanosecond precision.
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value)) return false;
  const enrolled = new Date(value);
  if (!Number.isFinite(enrolled.getTime())) return false;
  if (enrolled.toISOString().slice(0, 19) !== value.slice(0, 19)) return false;
  // A token returned during enrollment does not prove a subsequent sign-in.
  return enrolled.getTime() < authTime * 1000;
}

function matchesEnrollment(user: Record<string, unknown>, proof: AccountProof) {
  const { authentication, authTime } = proof;
  const factors = user.mfaInfo;
  if (authentication.purpose === 'setup') {
    return !('mfaInfo' in user) || (Array.isArray(factors) && factors.length === 0);
  }
  if (!Array.isArray(factors) || factors.length !== 1) return false;
  const [factor] = factors;
  if (!isRecord(factor) || factor.mfaEnrollmentId !== authentication.factorId) return false;
  if (!isRecord(factor.totpInfo) || !enrolledBeforeLogin(factor.enrolledAt, authTime)) return false;
  if (proof.enrollmentDeadline === undefined) return true;
  const enrolledAt = Date.parse(String(factor.enrolledAt)) / 1000;
  return enrolledAt >= proof.enrollmentDeadline - 900 && enrolledAt < proof.enrollmentDeadline;
}

function enabledSinceLogin(user: Record<string, unknown>, authTime: number) {
  // Firebase Admin treats an omitted disabled field as enabled. Reject malformed flags.
  if ('disabled' in user && user.disabled !== false) return false;
  if (typeof user.validSince !== 'string' || !/^[1-9][0-9]{0,12}$/.test(user.validSince)) return false;
  // A refresh changes iat, not the original authentication. Deny same-second ambiguity.
  return authTime > Number(user.validSince);
}

function matchesCurrentAccount(result: unknown, tenantId: string, proof: AccountProof) {
  if (!isRecord(result) || !Array.isArray(result.users) || result.users.length !== 1) return false;
  const [user] = result.users;
  if (!isRecord(user) || user.tenantId !== tenantId || user.localId !== proof.uid) return false;
  if (user.email !== proof.email || user.emailVerified !== true) return false;
  return enabledSinceLogin(user, proof.authTime) && matchesEnrollment(user, proof);
}

export { lookupAccount, matchesCurrentAccount };
export type { AccountLookup, Authentication, OperatorTenant };
