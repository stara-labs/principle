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

// Only an already active administrator can return. No invitation is accepted here.
async function returnSession(db: pg.Pool, project: string, token: string, readAccount: AccountReader) {
  const claims = await authenticated(token);
  const issuer = 'https://securetoken.google.com/' + project;
  if (!claims || claims.payload.iss !== issuer || claims.payload.aud !== project) return null;
  const { sub, auth_time, exp, tenant, email } = claims;
  if (!await standing(readAccount, project, tenant, sub, email, auth_time)) return null;
  const handle = randomBytes(32).toString('base64url');
  const digest = createHash('sha256').update(handle).digest();
  const confirmed = await signIn(db, {
    issuer, tenant, subject: sub, email, authenticatedAt: auth_time, exp,
  }, digest);
  return confirmed ? { sessionToken: handle } : null;
}

type Approval = { approvalId: string; project: string; tenant: string; email: string };

function matchesInvitation(payload: JWTPayload, issuer: string, tenant: string, context: Approval) {
  return payload.iss === issuer && payload.aud === context.project &&
    tenant === context.tenant && payload.email === context.email;
}

function sameApproval(original: Approval, current: Approval) {
  return current.approvalId === original.approvalId && current.project === original.project &&
    current.tenant === original.tenant && current.email === original.email;
}

// Internal observation only. Never accept this result from a client or use it as a session.
async function verify(db: pg.Pool, firm: string, invitation: string, token: string, readAccount: AccountReader) {
  try {
    const claims = await authenticated(token);
    if (!claims) return null;
    const { payload, sub, auth_time, exp, tenant } = claims;
    // Read current context after the network call. No client-selected issuer or tenant.
    const access = activationAccess(db);
    const context = await access.context(firm, invitation);
    if (!context || exp <= Date.now() / 1000) return null;
    const issuer = 'https://securetoken.google.com/' + context.project;
    if (!matchesInvitation(payload, issuer, tenant, context)) return null;
    if (!await standing(readAccount, context.project, context.tenant, sub, context.email, auth_time)) return null;
    const fresh = await access.context(firm, invitation);
    if (!fresh || exp <= Date.now() / 1000 || !sameApproval(context, fresh)) return null;
    return {
      organizationId: context.organizationId, invitationId: context.invitationId,
      issuer, tenant: context.tenant, subject: sub,
      approvalId: context.approvalId, email: context.email, exp,
    };
  } catch {
    // Token, provider and database errors can carry sensitive input.
    return null;
  }
}

async function verifyFirstAdmin(db: pg.Pool, firm: string, invitation: string, token: string, readAccount: AccountReader) {
  const verified = await verify(db, firm, invitation, token, readAccount);
  if (!verified) return null;
  const { organizationId, invitationId, issuer, tenant, subject } = verified;
  return { organizationId, invitationId, issuer, tenant, subject };
}

// Trusted server only. A fresh pool statement commits before the handle leaves this call.
async function activateFirstAdmin(db: pg.Pool, firm: string, invitation: string, token: string, readAccount: AccountReader) {
  const verified = await verify(db, firm, invitation, token, readAccount);
  if (!verified) return null;
  try {
    const sessionToken = randomBytes(32).toString('base64url');
    const digest = createHash('sha256').update(sessionToken).digest();
    const membershipId = await activationAccess(db).activate(verified, digest);
    if (!membershipId) return null;
    return { organizationId: verified.organizationId, membershipId, sessionToken };
  } catch {
    return null;
  }
}

export { activateFirstAdmin, returnSession, verifyFirstAdmin };
export type { AccountKey, AccountReader };
