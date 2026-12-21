import type { FirmEntitlement } from './features.ts';
import { createHash, randomBytes } from 'node:crypto';
import { importX509, jwtVerify, type JWTPayload } from 'jose';
import type pg from 'pg';
import { activationAccess, signIn } from './database/activation.repository.ts';

const certificates = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

async function signingKey({ alg, kid }: { alg: string; kid?: string }) {
  if (alg !== 'RS256' || !kid) throw new Error('Invalid signing key');
  const response = await fetch(certificates, { redirect: 'error', signal: AbortSignal.timeout(3000) });
  if (!response.ok) throw new Error('Signing keys unavailable');
  const keys = await response.json();
  if (!Object.hasOwn(keys, kid) || typeof keys[kid] !== 'string') throw new Error('Unknown signing key');
  return importX509(keys[kid], 'RS256');
}

type AccountKey = { project: string; tenant: string; subject: string };

// Trusted server dependency. Read the current tenant account on every call.
type AccountReader = (key: AccountKey, signal: AbortSignal) => Promise<null | (AccountKey & {
  email: string; emailVerified: boolean; disabled: boolean; validAfterSeconds: number;
})>;

async function currentAccount(read: AccountReader, key: AccountKey) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const timeout = new Promise<null>(resolve => {
      controller.signal.addEventListener('abort', () => resolve(null), { once: true });
    });
    return await Promise.race([read(key, controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function validSubject(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.isWellFormed() &&
    !value.includes('\0') && value.length <= 128;
}

function authenticationTime({ auth_time, iat, exp }: JWTPayload) {
  if (typeof auth_time !== 'number' || !Number.isSafeInteger(auth_time) || auth_time <= 0) return null;
  if (!iat || !Number.isSafeInteger(iat) || auth_time > iat || iat > Date.now() / 1000) return null;
  if (!exp || !Number.isSafeInteger(exp)) return null;
  return { auth_time, exp };
}

function passwordAndTotpTenant(firebase: unknown) {
  if (!firebase || typeof firebase !== 'object') return null;
  if (!('sign_in_provider' in firebase) || firebase.sign_in_provider !== 'password') return null;
  if (!('sign_in_second_factor' in firebase) || firebase.sign_in_second_factor !== 'totp') return null;
  if (!('tenant' in firebase) || typeof firebase.tenant !== 'string') return null;
  return firebase.tenant;
}

async function authenticated(token: string) {
  const { payload } = await jwtVerify(token, signingKey, {
    algorithms: ['RS256'], requiredClaims: ['iat', 'exp', 'auth_time', 'sub', 'iss', 'aud'],
  });
  const { sub, email } = payload;
  if (!validSubject(sub)) return null;
  const time = authenticationTime(payload);
  if (!time || payload.email_verified !== true) return null;
  const tenant = passwordAndTotpTenant(payload.firebase);
  if (tenant === null || typeof email !== 'string') return null;
  return { payload, sub, auth_time: time.auth_time, exp: time.exp, tenant, email };
}

async function standing(readAccount: AccountReader, project: string, tenant: string, sub: string,
  email: string, auth_time: number) {
  const account = await currentAccount(readAccount, {
    project, tenant, subject: sub,
  });
  // A refreshed token can have a new iat but an old authentication. Deny same-second ambiguity.
  if (!account || account.project !== project || account.tenant !== tenant ||
      account.subject !== sub || account.email !== email || account.emailVerified !== true ||
      account.disabled !== false || !Number.isSafeInteger(account.validAfterSeconds) ||
      account.validAfterSeconds <= 0 || auth_time <= account.validAfterSeconds) return false;

  return true;
}

// Never trust a caller-supplied actor, tenant or authentication timestamp.
// Reauthentication callers must also bind this proof to the current session.
async function verifiedAccount(project: string, token: string, readAccount: AccountReader) {
  const claims = await authenticated(token);
  const issuer = 'https://securetoken.google.com/' + project;
  if (!claims || claims.payload.iss !== issuer || claims.payload.aud !== project) return null;
  const { sub, auth_time, exp, tenant, email } = claims;
  if (!await standing(readAccount, project, tenant, sub, email, auth_time)) return null;
  if (exp <= Date.now() / 1000) return null;
  return { issuer, tenant, subject: sub, email, authenticatedAt: auth_time, exp };
}

function newHandle() {
  const sessionToken = randomBytes(32).toString('base64url');
  return { sessionToken, digest: createHash('sha256').update(sessionToken).digest() };
}

// Return requires an active membership. It never consumes a pending offer.
async function returnSession(db: pg.Pool, project: string, token: string, readAccount: AccountReader, memberEntry?: FirmEntitlement) {
  const proof = await verifiedAccount(project, token, readAccount);
  if (!proof) return null;
  const { sessionToken, digest } = newHandle();
  return await signIn(db, proof, digest, memberEntry) ? { sessionToken } : null;
}

type InvitationContext = {
  organizationId: string;
  invitationId: string;
  project: string;
  tenant: string;
  email: string;
  approvalId?: string;
  label?: string;
};

type ReadInvitation<T> = (firm: string, invitation: string, subject: string) => Promise<T | null>;

// Both reads are scoped to the same firm and invitation by the repository.
// Also pin the administrator approval or staff label across the account read.
function unchanged(before: InvitationContext, after: InvitationContext) {
  return before.approvalId === after.approvalId && before.project === after.project &&
    before.label === after.label && before.tenant === after.tenant && before.email === after.email;
}

function matchesInvitation(payload: JWTPayload, issuer: string, tenant: string, context: InvitationContext) {
  return payload.iss === issuer && payload.aud === context.project &&
    tenant === context.tenant && payload.email === context.email;
}

// Internal observation only. Never accept this result from a client or use it as a session.
async function verify<T extends InvitationContext>(load: ReadInvitation<T>, firm: string, invitation: string,
  token: string, readAccount: AccountReader) {
  try {
    const claims = await authenticated(token);
    if (!claims) return null;
    const { payload, sub, auth_time, exp, tenant } = claims;
    // Read current context after the network call. No client-selected issuer or tenant.
    const context = await load(firm, invitation, sub);
    if (!context || exp <= Date.now() / 1000) return null;
    const issuer = 'https://securetoken.google.com/' + context.project;
    if (!matchesInvitation(payload, issuer, tenant, context)) return null;
    if (!await standing(readAccount, context.project, context.tenant, sub, context.email, auth_time)) return null;
    const fresh = await load(firm, invitation, sub);
    if (!fresh || exp <= Date.now() / 1000 || !unchanged(context, fresh)) return null;
    return { ...fresh, issuer, subject: sub, authenticatedAt: auth_time, exp };
  } catch {
    // Token, provider and database errors can carry sensitive input.
    return null;
  }
}

async function verifyFirstAdmin(db: pg.Pool, firm: string, invitation: string, token: string, readAccount: AccountReader) {
  const verified = await verify(activationAccess(db).context, firm, invitation, token, readAccount);
  if (!verified) return null;
  const { organizationId, invitationId, issuer, tenant, subject } = verified;
  return { organizationId, invitationId, issuer, tenant, subject };
}

// Trusted server only. A fresh pool statement commits before the handle leaves this call.
async function activateFirstAdmin(db: pg.Pool, firm: string, invitation: string, token: string, readAccount: AccountReader) {
  const verified = await verify(activationAccess(db).context, firm, invitation, token, readAccount);
  if (!verified) return null;
  try {
    const { sessionToken, digest } = newHandle();
    const membershipId = await activationAccess(db).activate(verified, digest);
    if (!membershipId) return null;
    return { organizationId: verified.organizationId, membershipId, sessionToken };
  } catch {
    return null;
  }
}

// Preview and acceptance are separate requests. Both require a fresh account
// read and current offer. Only the protected staff function can commit a grant.
async function verifyStaff(db: pg.Pool, firm: string, invitation: string, token: string,
  readAccount: AccountReader, rollout: FirmEntitlement) {
  const proof = await verify(activationAccess(db, rollout).staffContext, firm, invitation, token, readAccount);
  return proof?.label;
}

async function activateStaff(db: pg.Pool, firm: string, invitation: string, token: string,
  readAccount: AccountReader, displayName: string, rollout: FirmEntitlement) {
  const access = activationAccess(db, rollout);
  const proof = await verify(access.staffContext, firm, invitation, token, readAccount);
  if (!proof) return null;
  const { sessionToken, digest } = newHandle();
  return await access.acceptStaff(proof, digest, displayName) ? { sessionToken } : null;
}

export { activateFirstAdmin, activateStaff, returnSession, verifiedAccount, verifyFirstAdmin, verifyStaff };
export type { AccountKey, AccountReader };
