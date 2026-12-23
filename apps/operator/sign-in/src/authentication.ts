type Operator = { email: string; tenantId: string; apiKey: string };
type Challenge = { mfaEnrollmentId: string; mfaPendingCredential: string };

const passwordPath = '/v1/accounts:signInWithPassword';
const codePath = '/v2/accounts/mfaSignIn:finalize';

function requireValid(valid: unknown): asserts valid {
  if (!valid) throw new Error('Operator authentication unavailable');
}

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requestOptions(page: AbortSignal): RequestInit {
  return {
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.any([page, AbortSignal.timeout(15_000)]),
  };
}

async function loadOperator(page: AbortSignal): Promise<Operator> {
  const response = await fetch('/internal/sign-in/config', {
    ...requestOptions(page), mode: 'same-origin', credentials: 'same-origin',
  });
  requireValid(response.status === 200);
  const config: unknown = await response.json();
  requireValid(isObject(config));
  const { email, apiKey, tenantId } = config;
  requireValid(hasText(email) && hasText(apiKey) && hasText(tenantId));
  return { email, apiKey, tenantId };
}

async function googleSignIn(
  page: AbortSignal,
  operator: Operator,
  path: typeof passwordPath | typeof codePath,
  fields: Record<string, unknown>,
) {
  const url = new URL(path, 'https://identitytoolkit.googleapis.com');
  url.searchParams.set('key', operator.apiKey);
  const response = await fetch(url, {
    ...requestOptions(page), method: 'POST', credentials: 'omit',
    // Google checks the allowed browser origin. Never include the current path or query.
    referrerPolicy: 'origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...fields, tenantId: operator.tenantId }),
  });
  requireValid(response.status === 200);
  const result: unknown = await response.json();
  requireValid(isObject(result));
  return result;
}

async function requestChallenge(page: AbortSignal, operator: Operator, password: string): Promise<Challenge> {
  const result = await googleSignIn(page, operator, passwordPath, {
    email: operator.email, password, returnSecureToken: true,
  });
  // Never exchange a password-only token or guess between enrolled authenticators.
  const { mfaPendingCredential, mfaInfo } = result;
  requireValid(!result.idToken && hasText(mfaPendingCredential) && Array.isArray(mfaInfo));
  const factors = mfaInfo.filter(isObject).filter(factor => isObject(factor.totpInfo));
  requireValid(factors.length === 1 && hasText(factors[0].mfaEnrollmentId));
  return { mfaEnrollmentId: factors[0].mfaEnrollmentId, mfaPendingCredential };
}

async function changeSession(page: AbortSignal, path: 'session' | 'logout', body: object) {
  const response = await fetch(`/internal/sign-in/${path}`, {
    ...requestOptions(page), method: 'POST', mode: 'same-origin', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  requireValid(response.status === 204);
}

async function signIn(page: AbortSignal, operator: Operator, challenge: Challenge, verificationCode: string) {
  const { idToken } = await googleSignIn(page, operator, codePath, {
    ...challenge, totpVerificationInfo: { verificationCode },
  });
  requireValid(hasText(idToken));
  await changeSession(page, 'session', { idToken });
}

async function signOut(page: AbortSignal) {
  await changeSession(page, 'logout', {});
}

export { loadOperator, requestChallenge, signIn, signOut };
export type { Challenge, Operator };
