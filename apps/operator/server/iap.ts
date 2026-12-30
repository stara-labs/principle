import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';

type NamedIdentity = { subject: string; email: string };

const keys = createRemoteJWKSet(new URL('https://www.gstatic.com/iap/verify/public_key-jwk'), { timeoutDuration: 4000 });

async function workIdentity(profile: { audience: string }, assertion: string, key: JWTVerifyGetKey = keys) {
  let payload;
  try {
    ({ payload } = await jwtVerify(assertion, key, {
      algorithms: ['ES256'], issuer: 'https://cloud.google.com/iap', audience: profile.audience,
      requiredClaims: ['sub', 'email', 'iat', 'exp'], maxTokenAge: '11m',
    }));
  } catch (error) {
    // Refuse an invalid assertion normally. A key service outage or internal
    // error must remain distinguishable from an ordinary denied viewer.
    if (error instanceof errors.JWTClaimValidationFailed || error instanceof errors.JWTExpired ||
        error instanceof errors.JWSInvalid || error instanceof errors.JWTInvalid ||
        error instanceof errors.JWSSignatureVerificationFailed || error instanceof errors.JOSEAlgNotAllowed ||
        error instanceof errors.JWKSNoMatchingKey) return undefined;
    throw error;
  }
  if (payload.aud !== profile.audience || !payload.sub || typeof payload.email !== 'string') return undefined;
  return { subject: payload.sub, email: payload.email };
}

async function identity<T extends NamedIdentity>(profile: { audience: string; operators: T[] }, assertion: string, key?: JWTVerifyGetKey) {
  const work = await workIdentity(profile, assertion, key);
  if (!work) return undefined;
  return profile.operators.find(item => item.subject === work.subject && item.email === work.email);
}

export { identity, workIdentity };
export type { JWTVerifyGetKey };
