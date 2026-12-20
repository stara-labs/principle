import { createHash, randomBytes } from 'node:crypto';
import { importX509, jwtVerify } from 'jose';
import type pg from 'pg';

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

async function authenticated(token: string) {
  const { payload } = await jwtVerify(token, signingKey, {
    algorithms: ['RS256'], requiredClaims: ['iat', 'exp', 'auth_time', 'sub', 'iss', 'aud'],
  });
  const { sub, auth_time, iat, exp, firebase } = payload;
  if (typeof sub !== 'string' || !sub.trim() || !sub.isWellFormed() || sub.includes('\0') || sub.length > 128 ||
      typeof auth_time !== 'number' || !Number.isSafeInteger(auth_time) || auth_time <= 0 ||
      !iat || !Number.isSafeInteger(iat) || auth_time > iat || iat > Date.now() / 1000 ||
      !exp || !Number.isSafeInteger(exp) || payload.email_verified !== true ||
      !firebase || typeof firebase !== 'object' ||
      !('sign_in_provider' in firebase) || firebase.sign_in_provider !== 'password' ||
      !('sign_in_second_factor' in firebase) || firebase.sign_in_second_factor !== 'totp' ||
      !('tenant' in firebase) || typeof firebase.tenant !== 'string' || typeof payload.email !== 'string') return null;

  return { payload, sub, auth_time, exp, firebase: { tenant: firebase.tenant }, email: payload.email };
}

async function standing(readAccount: AccountReader, project: string, tenant: string, sub: string,
  email: string, auth_time: number) {
  const account = await currentAccount(readAccount, {
    project: project, tenant: tenant, subject: sub,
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
  const { sub, auth_time, exp, firebase, email } = claims;
  if (!await standing(readAccount, project, firebase.tenant, sub, email, auth_time)) return null;
  const handle = randomBytes(32).toString('base64url');
  const digest = createHash('sha256').update(handle).digest();
  const result = await db.query('SELECT firm_access.sign_in($1,$2,$3,$4,$5,$6,$7) AS member',
    [issuer, firebase.tenant, sub, email, auth_time, exp, digest]);
  return result.rows[0]?.member ? { sessionToken: handle } : null;
}

// Internal observation only. Never accept this result from a client or use it as a session.
async function verify(db: pg.Pool, firm: string, invitation: string, token: string, readAccount: AccountReader) {
  try {
    const claims = await authenticated(token);
    if (!claims) return null;
    const { payload, sub, auth_time, exp, firebase } = claims;
    // Read current context after the network call. No client-selected issuer or tenant.
    const initialContext = () => db.query('SELECT * FROM firm_access.initial_context($1, $2)', [firm, invitation]);
    const { rows } = await initialContext();
    if (rows.length !== 1 || exp <= Date.now() / 1000) return null;
    const context = rows[0];
    const issuer = 'https://securetoken.google.com/' + context.project;
    if (payload.iss !== issuer || payload.aud !== context.project ||
        firebase.tenant !== context.tenant || payload.email !== context.work_email) return null;
    if (!await standing(readAccount, context.project, context.tenant, sub, context.work_email, auth_time)) return null;
    const { rows: fresh } = await initialContext();
    if (fresh.length !== 1 || exp <= Date.now() / 1000 ||
        fresh[0].approval_id !== context.approval_id || fresh[0].project !== context.project ||
        fresh[0].tenant !== context.tenant || fresh[0].work_email !== context.work_email) return null;
    return {
      organizationId: context.organization_id, invitationId: context.invitation_id,
      issuer, tenant: context.tenant, subject: sub,
      approvalId: context.approval_id, email: context.work_email, exp,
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
    const { organizationId, invitationId, approvalId, issuer, tenant, subject, email, exp } = verified;
    const sessionToken = randomBytes(32).toString('base64url');
    const digest = createHash('sha256').update(sessionToken).digest();
    const { rows: [result] } = await db.query(
      'SELECT firm_access.activate($1,$2,$3,$4,$5,$6,$7,$8,$9) AS membership',
      [organizationId, invitationId, approvalId, issuer, tenant, subject, email, exp, digest]);
    if (!result?.membership) return null;
    return { organizationId, membershipId: result.membership, sessionToken };
  } catch {
    return null;
  }
}

export { activateFirstAdmin, returnSession, verifyFirstAdmin };
export type { AccountReader };
