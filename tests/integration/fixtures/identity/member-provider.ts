import { mock } from 'node:test';
import { SignJWT } from 'jose';
import { certificate } from './certificate.ts';

type Person = { subject: string; email: string };
type Intercept = {
  request(): { method(): string; url(): string; postDataJSON(): Record<string, unknown> };
  abort(): Promise<void>;
  fulfill(reply: { json: object }): Promise<void>;
};

// Browser and server see separate provider surfaces. No account or challenge
// is created externally. Only the fixture holds the signing key.
function memberProvider(people: readonly Person[]) {
  const { privateKey, cert } = certificate();
  const project = 'example-project';
  const tenant = 'orchard';
  const api = 'https://identitytoolkit.googleapis.com';
  const validSince = String(Math.floor(Date.now() / 1000) - 60);
  function proof(person: Person, mfa = true, scopedTenant = tenant) {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      iss: 'https://securetoken.google.com/' + project, aud: project, sub: person.subject,
      email: person.email, email_verified: true, auth_time: now, iat: now, exp: now + 600,
      firebase: { tenant: scopedTenant, sign_in_provider: 'password', sign_in_second_factor: mfa ? 'totp' : undefined },
    }).setProtectedHeader({ alg: 'RS256', kid: 'fixture' }).sign(privateKey);
  }
  const provider = mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    if (url === 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com') {
      return Response.json({ fixture: cert });
    }
    if (url === api + '/v1/projects/' + project + '/tenants/' + tenant + '/accounts:lookup' &&
        options?.method === 'POST' && new Headers(options.headers).get('authorization') === 'Bearer fixture') {
      const person = people.find(item => options.body === JSON.stringify({ localId: [item.subject] }));
      if (person) return Response.json({ users: [{ localId: person.subject, tenantId: tenant, email: person.email,
        emailVerified: true, disabled: false, validSince }] });
    }
    return new Response(null, { status: 403 });
  });

  function authenticator(person: Person) {
    let challenged = false;
    return async (route: Intercept) => {
      const request = route.request();
      if (request.method() !== 'POST') return route.abort();
      const body = request.postDataJSON();
      if (body.tenantId !== tenant) return route.abort();
      if (request.url() === api + '/v1/accounts:signInWithPassword?key=public-test-key' &&
          body.email === person.email && body.password === 'synthetic-only') {
        challenged = true;
        return route.fulfill({ json: { mfaPendingCredential: 'challenge',
          mfaInfo: [{ totpInfo: {}, mfaEnrollmentId: 'factor' }] } });
      }
      if (request.url() === api + '/v2/accounts/mfaSignIn:finalize?key=public-test-key' && challenged &&
          body.mfaPendingCredential === 'challenge' && body.mfaEnrollmentId === 'factor' &&
          (body.totpVerificationInfo as { verificationCode?: string })?.verificationCode === '000000') {
        challenged = false;
        return route.fulfill({ json: { idToken: await proof(person) } });
      }
      return route.abort();
    };
  }
  return { project, tenant, proof, authenticator, close: () => provider.mock.restore() };
}

export { memberProvider };
export type { Person };
