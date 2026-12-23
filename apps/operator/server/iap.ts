import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

type NamedIdentity = { subject: string; email: string };

const keys = createRemoteJWKSet(new URL('https://www.gstatic.com/iap/verify/public_key-jwk'), { timeoutDuration: 4000 });

async function identity<T extends NamedIdentity>(profile: { audience: string; operators: T[] }, assertion: string, key: JWTVerifyGetKey = keys) {
  const { payload } = await jwtVerify(assertion, key, {
    algorithms: ['ES256'], issuer: 'https://cloud.google.com/iap', audience: profile.audience,
    requiredClaims: ['sub', 'email', 'iat', 'exp'], maxTokenAge: '11m',
  });
  return profile.operators.find(item => item.subject === payload.sub && item.email === payload.email &&
    payload.aud === profile.audience);
}

export { identity };
export type { JWTVerifyGetKey };
