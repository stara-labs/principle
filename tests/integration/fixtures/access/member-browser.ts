import type { ServerFixture, Session } from './lifecycle.ts';

type Route = {
  request(): { url(): string; postDataJSON(): { tenantId: string; email?: string; password?: string; totpVerificationInfo?: { verificationCode?: string } } };
  fulfill(response: { json: object; status?: number }): Promise<void>;
};

// Never include Playwright input, locators or provider exceptions in failure output.
function bounded(step: string) {
  return (): never => { throw new Error('staff access / ' + step); };
}

async function launchMembershipBrowser(browserPath: string) {
  const { chromium } = await import(browserPath);
  return chromium.launch();
}

type Browser = Awaited<ReturnType<typeof launchMembershipBrowser>>;
type Page = Awaited<ReturnType<Browser['newPage']>>;

function challengeFor(actor: Session, fixture: ServerFixture) {
  let challenged = false;
  return async (route: Route) => {
    const request = route.request();
    const data = request.postDataJSON();
    const path = new URL(request.url()).pathname;
    if (data.tenantId === actor.tenant) {
      if (path === '/v1/accounts:signInWithPassword' && data.email === actor.email && data.password === 'synthetic-only') {
        challenged = true;
        return route.fulfill({ json: { mfaPendingCredential: 'pending',
          mfaInfo: [{ totpInfo: {}, mfaEnrollmentId: 'fixture' }] } });
      }
      if (path === '/v2/accounts/mfaSignIn:finalize' && challenged && data.totpVerificationInfo?.verificationCode === '000000') {
        challenged = false;
        return route.fulfill({ json: { idToken: await fixture.sign(actor) } });
      }
    }
    await route.fulfill({ status: 403, json: {} });
  };
}

async function signIn(page: Page, actor: Session, label = 'Cedar Example') {
  await page.getByLabel('Firm code').fill(actor.tenant).catch(bounded('enter firm code'));
  await page.getByRole('button', { name: 'Continue', exact: true }).press('Enter');
  await page.getByLabel('Work email').fill(actor.email).catch(bounded('enter work email'));
  await page.getByLabel('Password').fill('synthetic-only').catch(bounded('enter password'));
  await page.getByRole('button', { name: 'Sign in', exact: true }).press('Enter');
  await page.getByLabel('Six-digit code').fill('000000').catch(bounded('enter authenticator code'));
  await page.getByRole('button', { name: 'Verify code', exact: true }).press('Enter');
  await page.getByRole('heading', { name: label }).waitFor().catch(bounded('reach expected firm'));
}

function signedInPages(browser: Browser, fixture: ServerFixture) {
  async function pageFor(actor: Session, label?: string) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await context.route('**/*', (route: { request(): { url(): string }; continue(): Promise<void>; abort(): Promise<void> }) =>
      new URL(route.request().url()).origin === fixture.origin ? route.continue() : route.abort());
    await context.route('https://identitytoolkit.googleapis.com/**', challengeFor(actor, fixture));
    await page.goto(fixture.origin + '/sign-in').catch(bounded('open sign-in'));
    await signIn(page, actor, label);
    return page;
  }
  return pageFor;
}

async function capture(target: Page, name: string) {
  if (!process.env.MEMBERSHIP_CAPTURES) return;
  for (const colorScheme of ['light', 'dark']) {
    await target.emulateMedia({ colorScheme });
    await target.evaluate(() => document.fonts.ready.then(() => true));
    await target.screenshot({ path: process.env.MEMBERSHIP_CAPTURES + '/' + name + '-' + colorScheme + '.jpg',
      quality: 90, fullPage: true });
  }
}

type PageFor = ReturnType<typeof signedInPages>;
export { bounded, capture, launchMembershipBrowser, signedInPages, signIn };
export type { Page, PageFor };
