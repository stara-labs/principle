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

// Internal observation only. Never accept this result from a client or use it as a session.
export async function verifyFirstAdmin(db: pg.Pool, firm: string, invitation: string, token: string) {
  try {
    const { payload } = await jwtVerify(token, signingKey, {
      algorithms: ['RS256'], requiredClaims: ['iat', 'exp', 'auth_time', 'sub', 'iss', 'aud'],
    });
    const { sub, auth_time, iat, exp, firebase } = payload;
    if (typeof sub !== 'string' || !sub.trim() || sub.length > 128 ||
        typeof auth_time !== 'number' || !Number.isSafeInteger(auth_time) || auth_time <= 0 ||
        !iat || !Number.isSafeInteger(iat) || auth_time > iat || iat > Date.now() / 1000 ||
        !exp || !Number.isSafeInteger(exp) || payload.email_verified !== true ||
        !firebase || typeof firebase !== 'object' ||
        !('sign_in_provider' in firebase) || firebase.sign_in_provider !== 'password' ||
        !('sign_in_second_factor' in firebase) || firebase.sign_in_second_factor !== 'totp' ||
        !('tenant' in firebase)) return null;

    // Read current context after the network call. No client-selected issuer or tenant.
    const { rows } = await db.query('SELECT * FROM firm_access.initial_context($1, $2)', [firm, invitation]);
    if (rows.length !== 1 || exp <= Date.now() / 1000) return null;
    const context = rows[0];
    const issuer = 'https://securetoken.google.com/' + context.project;
    if (payload.iss !== issuer || payload.aud !== context.project ||
        firebase.tenant !== context.tenant || payload.email !== context.work_email) return null;
    return {
      organizationId: context.organization_id, invitationId: context.invitation_id,
      issuer, tenant: context.tenant, subject: sub,
    };
  } catch {
    // Token, provider and database errors can carry sensitive input.
    return null;
  }
}
