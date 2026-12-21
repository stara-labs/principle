import { isDeepStrictEqual } from 'node:util';
import type { ActivationHost } from './activation.ts';

type ProviderRoute = {
  request(): { url(): string; headers(): Record<string, string>; method(): string; postDataJSON(): Record<string, unknown> };
  fulfill(reply: { json: object; status?: number }): Promise<void>;
};

function identityProvider(origin: string, email: string, proof: string) {
  const provider = { tenant: 'south', challenge: proof };
  let passwords = 0;
  const calls: string[] = [];
  const expected: Record<string, object> = {
    'accounts:signInWithPassword': { email, password: 'synthetic-only', returnSecureToken: true },
    'mfaEnrollment:start': { idToken: 'password-stage', totpEnrollmentInfo: {} },
    'mfaEnrollment:finalize': { idToken: 'password-stage', totpVerificationInfo: { sessionInfo: 'setup', verificationCode: '000000' } },
    'mfaSignIn:finalize': { mfaPendingCredential: 'challenge', mfaEnrollmentId: 'factor', totpVerificationInfo: { verificationCode: '000000' } },
  };

  function validRequest(req: ReturnType<ProviderRoute['request']>, op: string) {
    const version = op === 'accounts:signInWithPassword' ? 'v1' : 'v2/accounts';
    return req.method() === 'POST' && req.headers().referer === origin + '/' &&
      req.url() === 'https://identitytoolkit.googleapis.com/' + version + '/' + op + '?key=public-test-key' &&
      isDeepStrictEqual(req.postDataJSON(), { tenantId: provider.tenant, ...expected[op] });
  }

  // First show outage and rejection, then a failed setup, a completed setup and fresh MFA.
  async function respond(route: ProviderRoute) {
    const req = route.request();
    const op = new URL(req.url()).pathname.split('/').at(-1)!;
    calls.push(op);
    if (!validRequest(req, op)) {
      calls.push('invalid request');
      return route.fulfill({ status: 403, json: {} });
    }
    if (op === 'accounts:signInWithPassword') {
      if (++passwords === 1) return route.fulfill({ status: 503, json: {} });
      if (passwords === 2) return route.fulfill({ status: 400, json: {} });
      if (passwords <= 4) return route.fulfill({ json: { idToken: 'password-stage' } });
      return route.fulfill({ json: { mfaPendingCredential: 'challenge', mfaInfo: [{ totpInfo: {}, mfaEnrollmentId: 'factor' }] } });
    }
    if (op === 'mfaEnrollment:start' && passwords === 3) return route.fulfill({ status: 400, json: {} });
    if (op === 'mfaEnrollment:start') return route.fulfill({ json: { totpSessionInfo: { sessionInfo: 'setup', sharedSecretKey: 'EXAMPLE' } } });
    if (op === 'mfaEnrollment:finalize') return route.fulfill({ json: {} });
    if (op === 'mfaSignIn:finalize') return route.fulfill({ json: { idToken: provider.challenge } });
    await route.fulfill({ status: 403, json: {} });
  }
  return { provider, calls, respond };
}

async function openActivationBrowser(host: ActivationHost, proof: string, driver: string) {
  const { email, origin } = host;
  const { chromium } = await import(driver);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 320, height: 720 } });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const { provider, calls, respond } = identityProvider(origin, email, proof);
    await context.route('https://identitytoolkit.googleapis.com/**', respond);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    async function password() {
      await page.getByLabel('Work email').fill(email);
      await page.getByLabel('Password').fill('synthetic-only');
      await button('Sign in').press('Enter');
    }
    async function code() {
      await page.getByLabel('Six-digit code').fill('000000');
      await button('Verify code').press('Enter');
    }
    const capture = async (name: string) => {
      if (!process.env.ONBOARDING_CAPTURES) return;
      for (const width of [1280, 320]) {
        await page.setViewportSize({ width, height: 720 });
        await page.evaluate(() => document.fonts.ready.then(() => true));
        await page.screenshot({ path: process.env.ONBOARDING_CAPTURES + '/' + name + '-' + width + '.jpg', quality: 88 });
      }
    };
    async function captureHome(state: 'enabled' | 'excluded') {
      if (!process.env.ONBOARDING_CAPTURES) return;
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme, forcedColors: 'none' });
        await capture('invitations-' + state + '-' + colorScheme);
      }
    }
    return { page, context, provider, calls, button, password, code, capture, captureHome, close: () => browser.close() };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

type ActivationBrowser = Awaited<ReturnType<typeof openActivationBrowser>>;
type OrganizationRequest = (action: string, member?: string, cookie?: string) => Promise<Response>;
export { openActivationBrowser };
export type { ActivationBrowser, OrganizationRequest };
