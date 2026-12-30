type Operator = { managed?: boolean; directoryOnly?: boolean; email: string; tenantId: string; apiKey: string; setupExpiresAt?: number };
type Challenge = { mfaEnrollmentId: string; mfaPendingCredential: string };

type Setup = { idToken: string; sessionInfo: string; key: string; expiresAtMs: number };
type PasswordStep = { kind: 'setup'; setup: Setup } | { kind: 'code'; challenge: Challenge };

// The manual setup uses the authenticator's time-based defaults. Never encode
// a different profile in the QR code or guess at missing provider settings.
const operatorTotp = { algorithm: 'SHA1', digits: 6, period: 30 } as const;

class SetupRejection extends Error {
  readonly reason: 'invalid-code' | 'expired' | 'factor' | 'restricted' | 'throttled' | 'rejected';

  constructor(reason: SetupRejection['reason']) {
    super('Operator setup rejected');
    this.reason = reason;
  }
}

const startPath = '/v2/accounts/mfaEnrollment:start';
const finalizePath = '/v2/accounts/mfaEnrollment:finalize';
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
  const { setupExpiresAt } = config;
  const flags = config.managed === true ? { managed: true, directoryOnly: config.directoryOnly === true } : {};
  if (setupExpiresAt === undefined) return { ...flags, email, apiKey, tenantId };
  requireValid(typeof setupExpiresAt === 'number' && Number.isSafeInteger(setupExpiresAt) && setupExpiresAt > 0);
  return { ...flags, email, apiKey, tenantId, setupExpiresAt };
}

// Only recognize client rejections. A timeout, server failure or contradictory
// Google response cannot tell us whether enrollment took effect.
const rejectionStatuses = new Map<number, string[]>([
  [400, ['INVALID_ARGUMENT', 'FAILED_PRECONDITION', 'OUT_OF_RANGE']],
  [401, ['UNAUTHENTICATED']],
  [403, ['PERMISSION_DENIED']],
  [429, ['RESOURCE_EXHAUSTED']],
]);

const setupRejections: {
  reason: SetupRejection['reason']; statuses: number[]; codes: string[];
}[] = [
  { reason: 'invalid-code', statuses: [400], codes: ['INVALID_CODE'] },
  {
    reason: 'expired', statuses: [400, 401],
    codes: ['SESSION_EXPIRED', 'TOKEN_EXPIRED', 'CREDENTIAL_TOO_OLD_LOGIN_AGAIN'],
  },
  { reason: 'factor', statuses: [400, 403], codes: ['SECOND_FACTOR_EXISTS', 'SECOND_FACTOR_LIMIT_EXCEEDED'] },
  {
    reason: 'restricted', statuses: [400, 403],
    codes: ['OPERATION_NOT_ALLOWED', 'USER_DISABLED', 'UNVERIFIED_EMAIL', 'UNSUPPORTED_FIRST_FACTOR'],
  },
  { reason: 'throttled', statuses: [400, 429], codes: ['TOO_MANY_ATTEMPTS_TRY_LATER'] },
];

function rejectionReason(status: number, message: string): SetupRejection['reason'] {
  // Firebase appends optional detail after this exact separator. Never search
  // that detail for codes, forward it to the form or retain it in an error.
  const separator = ' : ';
  const [code] = message.split(separator, 1);
  requireValid(/^[A-Z][A-Z0-9_]*$/.test(code));
  requireValid(code === message || hasText(message.slice(code.length + separator.length)));
  const match = setupRejections.find(entry => entry.codes.includes(code));
  if (!match) return 'rejected';
  requireValid(match.statuses.includes(status));
  return match.reason;
}

async function checkSetupRejection(response: Response) {
  const statuses = rejectionStatuses.get(response.status);
  requireValid(statuses);
  const body: unknown = await response.json().catch(() => null);
  requireValid(isObject(body) && Object.keys(body).length === 1);
  const { error } = body;
  requireValid(isObject(error) && error.code === response.status && hasText(error.message));
  requireValid(error.status === undefined || (hasText(error.status) && statuses.includes(error.status)));
  throw new SetupRejection(rejectionReason(response.status, error.message));
}

async function googleRequest(
  page: AbortSignal,
  operator: Operator,
  path: typeof passwordPath | typeof codePath | typeof startPath | typeof finalizePath,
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
  if (path === finalizePath && response.status !== 200) await checkSetupRejection(response);
  requireValid(response.status === 200);
  const result: unknown = await response.json().catch(() => null);
  requireValid(isObject(result));
  if (path === finalizePath) {
    requireValid(!('error' in result) && !('errorMessage' in result) && !('needConfirmation' in result));
  }
  return result;
}

async function postToIssuer(page: AbortSignal, path: 'setup' | 'session' | 'logout', body: object) {
  const response = await fetch(`/internal/sign-in/${path}`, {
    ...requestOptions(page), method: 'POST', mode: 'same-origin', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  requireValid(response.status === 204);
}

async function authorizeSetup(page: AbortSignal, idToken: string, deadlineMs: number) {
  requireValid(Date.now() < deadlineMs);
  await postToIssuer(page, 'setup', { idToken });
  // The issuer checks the binding and current factors. Its reply can outlive the setup window.
  requireValid(!page.aborted && Date.now() < deadlineMs);
}

function googleDeadline(value: unknown) {
  requireValid(hasText(value) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value));
  const deadline = new Date(value);
  requireValid(Number.isFinite(deadline.getTime()) && deadline.toISOString().slice(0, 19) === value.slice(0, 19));
  return deadline.getTime();
}

async function beginSetup(page: AbortSignal, operator: Operator, idToken: string, deadlineMs: number): Promise<Setup> {
  await authorizeSetup(page, idToken, deadlineMs);
  const { totpSessionInfo } = await googleRequest(page, operator, startPath, { idToken, totpEnrollmentInfo: {} });
  requireValid(isObject(totpSessionInfo));
  const { sessionInfo, sharedSecretKey, verificationCodeLength, finalizeEnrollmentTime } = totpSessionInfo;
  requireValid(hasText(sessionInfo) && hasText(sharedSecretKey) && /^[A-Z2-7]{16,128}={0,6}$/.test(sharedSecretKey));
  requireValid(verificationCodeLength === operatorTotp.digits);
  requireValid(totpSessionInfo.hashingAlgorithm === operatorTotp.algorithm && totpSessionInfo.periodSec === operatorTotp.period);
  // Google returns Base32. Authenticator key URIs omit its trailing padding.
  const key = sharedSecretKey.replace(/=+$/, '');
  const expiresAtMs = Math.min(deadlineMs, googleDeadline(finalizeEnrollmentTime));
  requireValid(!page.aborted && Date.now() < expiresAtMs);
  return { idToken, sessionInfo, key, expiresAtMs };
}

function onlyAuthenticator(info: unknown) {
  requireValid(Array.isArray(info) && info.length === 1);
  const [factor] = info;
  requireValid(isObject(factor) && isObject(factor.totpInfo) && hasText(factor.mfaEnrollmentId));
  return factor.mfaEnrollmentId;
}

async function verifyPassword(page: AbortSignal, operator: Operator, password: string): Promise<PasswordStep> {
  const startedAt = Date.now();
  const result = await googleRequest(page, operator, passwordPath, {
    email: operator.email, password, returnSecureToken: true,
  });
  const { idToken, mfaPendingCredential, mfaInfo } = result;
  if (idToken === undefined) {
    requireValid(hasText(mfaPendingCredential));
    const challenge = { mfaPendingCredential, mfaEnrollmentId: onlyAuthenticator(mfaInfo) };
    return { kind: 'code', challenge };
  }
  requireValid(hasText(idToken) && mfaPendingCredential === undefined && operator.setupExpiresAt !== undefined);
  requireValid(mfaInfo === undefined || (Array.isArray(mfaInfo) && mfaInfo.length === 0));
  // Clear the key when the earlier of the issuer approval and fresh password proof expires.
  const deadline = Math.min(operator.setupExpiresAt * 1000, startedAt + 300_000);
  const setup = await beginSetup(page, operator, idToken, deadline);
  return { kind: 'setup', setup };
}

async function confirmSetup(page: AbortSignal, operator: Operator, setup: Setup, verificationCode: string) {
  const { idToken, sessionInfo, expiresAtMs } = setup;
  requireValid(/^[0-9]{6}$/.test(verificationCode));
  await authorizeSetup(page, idToken, expiresAtMs);
  // Discard Google's updated tokens. Only a fresh sign-in can request a panel session.
  const result = await googleRequest(page, operator, finalizePath, {
    idToken,
    // Name the factor without including the operator's identity or device details.
    displayName: 'Authenticator app',
    totpVerificationInfo: { sessionInfo, verificationCode },
  });
  requireValid(hasText(result.idToken));
}

async function signIn(page: AbortSignal, operator: Operator, challenge: Challenge, verificationCode: string) {
  const { idToken } = await googleRequest(page, operator, codePath, {
    ...challenge, totpVerificationInfo: { verificationCode },
  });
  requireValid(hasText(idToken));
  await postToIssuer(page, 'session', { idToken });
}

async function signOut(page: AbortSignal) {
  await postToIssuer(page, 'logout', {});
}

export { confirmSetup, loadOperator, operatorTotp, SetupRejection, signIn, signOut, verifyPassword };
export type { Operator, PasswordStep, Setup };
