import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { ActivationHost } from '../../fixtures/onboarding/activation.ts';
import { openActivationBrowser, type ActivationBrowser, type OrganizationRequest } from '../../fixtures/onboarding/browser.ts';
import { checkActivationInterruptions } from './activation-recovery.ts';

async function verifyWorkAccount(t: TestContext, host: ActivationHost, browser: ActivationBrowser) {
  const { origin, south } = host;
  const { page, button, password, code, calls, capture } = browser;
  await page.goto(origin + '/');
  await page.getByLabel('Firm code').waitFor();
  await t.test('signed out / root opens sign-in', () => assert.equal(page.url(), origin + '/sign-in'));
  await capture('firm-code');
  await page.goto(origin + '/activate#invalid');
  await page.locator('h1:focus').filter({ hasText: 'This invitation can’t be used' }).waitFor();
  await page.getByText(/Don’t forward the link/).waitFor();
  await page.goto(origin + '/activate#' + south.firm + '/' + south.invitation + '/south');
  await button('Verify work email').press('Enter');
  await page.getByLabel('Password').waitFor();
  await capture('signin-light');
  for (const name of ['Work email', 'Password']) {
    await t.test('activation / ' + name + ' field height', async () =>
      assert.equal(await page.getByLabel(name).evaluate((el: HTMLElement) => el.offsetHeight), 32));
  }
  await t.test('activation / compact submit height', async () =>
    assert.equal(await button('Sign in').evaluate((el: HTMLElement) => el.offsetHeight), 28));
  const passwordField = page.getByLabel('Password');
  await passwordField.hover();
  await t.test('activation / strong input hover', async () =>
    assert.equal(await passwordField.evaluate((el: HTMLElement) => getComputedStyle(el).borderTopColor), 'rgb(23, 23, 27)'));
  await page.mouse.move(0, 0);
  for (const title of ['Sign-in is temporarily unavailable', 'We couldn’t verify access']) {
    await password();
    await page.getByRole('heading', { name: title }).waitFor();
    await button('Back to sign-in').press('Enter');
    await button('Verify work email').press('Enter');
  }
  await password();
  await page.getByText('Authenticator setup didn’t finish').waitFor();
  await t.test('activation / fragment removed', () => assert.equal(page.url() === origin + '/activate', true));
  await button('Back to sign-in').press('Enter');
  await button('Verify work email').press('Enter');
  await password();
  await page.getByText('Set up your authenticator').waitFor();
  await code();
  await page.getByText(/Authenticator added/).waitFor();
  await t.test('activation / enrollment grants no session', async () => assert.equal((await page.context().cookies()).length, 0));
  await password();
  await page.getByText('Enter your authenticator code').waitFor();
  await page.emulateMedia({ colorScheme: 'dark' });
  await capture('challenge-dark');
  await t.test('activation / code field height', async () =>
    assert.equal(await page.getByLabel('Six-digit code').evaluate((el: HTMLElement) => el.offsetHeight), 32));
  await code();
  await t.test('activation / separate enrollment and sign-in', () => assert.deepEqual(calls, [
    'accounts:signInWithPassword', 'accounts:signInWithPassword',
    'accounts:signInWithPassword', 'mfaEnrollment:start', 'accounts:signInWithPassword', 'mfaEnrollment:start',
    'mfaEnrollment:finalize', 'accounts:signInWithPassword', 'mfaSignIn:finalize',
  ]));
}

async function captureAdministrator(browser: ActivationBrowser, state: 'confirm' | 'home') {
  if (!process.env.ONBOARDING_CAPTURES) return;
  for (const colorScheme of ['light', 'dark']) {
    await browser.page.emulateMedia({ colorScheme });
    await browser.capture('admin-' + state + '-' + colorScheme);
  }
}

async function acceptInvitation(t: TestContext, origin: string, browser: ActivationBrowser) {
  const { page, button } = browser;
  await page.getByRole('heading', { name: 'Join South Example as Organization Administrator?' }).waitFor();
  await t.test('activation / wrong firm directs the administrator to their onboarding contact', async () =>
    assert.ok(await page.getByText('If this is not your firm, close this page and contact your Principle onboarding contact.',
      { exact: true }).isVisible()));
  await captureAdministrator(browser, 'confirm');
  assert.equal((await page.context().cookies()).length, 0, 'no session before acceptance');
  await button('Accept invitation').press('Enter');
  await page.locator('h1:focus').filter({ hasText: 'South Example' }).waitFor();
  await t.test('organization / former page absent with an active session', async () =>
    assert.equal(await page.evaluate(async () => (await fetch('/organization', { redirect: 'manual' })).status), 404));
  await t.test('organization / firm URL', () => assert.ok(page.url() === origin + '/firm'));
  await page.getByText('Organization Administrator', { exact: true }).waitFor();
  await t.test('South / invitation guidance visible', async () =>
    assert.ok(await page.getByText('Invite staff and check the status of pending invitations. Don’t enter client information here.',
      { exact: true }).isVisible()));
  await captureAdministrator(browser, 'home');
  await t.test('organization / other firm hidden', async () => assert.equal(await page.getByText('North Example').count(), 0));
  const cookies = await page.context().cookies();
  assert.equal(cookies.length, 1, 'activation / exactly one session cookie');
  const cookie = cookies[0];
  await t.test('cookie / host prefix', () => assert.equal(cookie.name, '__Host-principle'));
  await t.test('cookie / HTTP only', () => assert.equal(cookie.httpOnly, true));
  await t.test('cookie / secure', () => assert.equal(cookie.secure, true));
  await t.test('cookie / same site', () => assert.equal(cookie.sameSite, 'Strict'));
  await t.test('cookie / root path', () => assert.equal(cookie.path, '/'));
  return cookie.name + '=' + cookie.value;
}

async function inviteStaff(t: TestContext, host: ActivationHost, browser: ActivationBrowser) {
  const { db, south } = host;
  const { page, button } = browser;
  await page.locator('summary').press('Enter');
  await page.getByText(/Lost access/).waitFor();
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await t.test('organization / fits at double text size', async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)));
  await page.emulateMedia({ forcedColors: 'active' });
  await button('Invite a Firm Member').press('Enter');
  await page.getByLabel('Work email', { exact: true }).fill('team@example.test');
  await button('Send invitation').press('Enter');
  await page.getByText('team@example.test', { exact: true }).waitFor();
  await t.test('organization / one same-firm invitation', async () => assert.equal((await db.query(`SELECT FROM firm_access.staff_invitations
    WHERE organization_id=$1 AND work_email='team@example.test'`, [south.firm])).rowCount, 1));
}

async function retryLostResend(t: TestContext, origin: string, browser: ActivationBrowser) {
  const { page, button, context } = browser;
  // A committed response may be lost. Closing and reopening the
  // panel must keep the original action until explicit resolution.
  type LostReply = {
    request(): { method(): string };
    fallback(): Promise<void>;
    fetch(): Promise<{ status(): number }>;
    abort(): Promise<void>;
  };
  let committed = 0;
  const lost = async (route: LostReply) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const response = await route.fetch();
    committed = response.status();
    await route.abort();
  };
  const endpoint = '**/api/admin/invitations';
  await page.route(endpoint, lost);
  try {
    await page.locator('fieldset:enabled').waitFor();
    const failed = page.waitForEvent('requestfailed', {
      predicate: (request: { method(): string; url(): string }) =>
        request.method() === 'POST' && request.url() === origin + '/api/admin/invitations',
    });
    await Promise.all([failed, button('Resend').click()]);
  } finally {
    await page.unroute(endpoint, lost);
  }
  assert.equal(committed, 200, 'organization / resend committed before lost reply');
  await button('Retry resend').waitFor();
  await button('Back to organization').press('Enter');
  await page.getByText(/Reopen invitations/).waitFor();
  await button('Invite a Firm Member').press('Enter');
  await page.getByRole('link', { name: 'Home' }).press('Enter');
  await page.getByText(/Reopen invitations/).waitFor();
  await button('Invite a Firm Member').press('Enter');
  await t.test('organization / Home retains unresolved resend', async () =>
    assert.ok(await button('Retry resend').isVisible()));
  await button('Retry resend').press('Enter');
  await page.locator('fieldset:enabled').waitFor();
  await button('Back to organization').press('Enter');
  await t.test('organization / no standalone invitation route', async () => assert.equal((await context.request.get(origin + '/admin/invitations')).status(), 404));
}

async function signOutAcrossTabs(t: TestContext, origin: string, browser: ActivationBrowser,
  access: OrganizationRequest, cookie: string) {
  const { page, context, button } = browser;
  const away = await context.newPage();
  await away.goto(origin + '/firm');
  await away.getByText('South Example').waitFor();
  await away.goto(origin + '/activate');
  const second = await context.newPage();
  await second.goto(origin + '/');
  await second.getByText('South Example').waitFor();
  await t.test('organization / root verifies and opens firm', () => assert.equal(second.url(), origin + '/firm'));
  await second.getByRole('button', { name: 'Invite a Firm Member' }).press('Enter');
  await second.getByText('team@example.test', { exact: true }).waitFor();
  await button('Sign out').press('Enter');
  await page.getByText('You signed out').waitFor();
  await second.getByText('We couldn’t verify access').waitFor({ timeout: 5000 });
  await t.test('organization / second tab clears address', async () => assert.equal(await second.getByText('team@example.test', { exact: true }).count(), 0));
  await t.test('organization / logout clears cookies', async () => assert.equal((await page.context().cookies()).length, 0));
  await t.test('organization / old cookie denied', async () => assert.equal((await access('entry', '', cookie)).status, 403));
  await away.goBack();
  await away.getByText('Return to your firm').waitFor({ timeout: 5000 });
  await t.test('organization / away tab clears firm', async () => assert.equal(await away.getByText('South Example').count(), 0));
  await page.reload();
  await page.getByText('Return to your firm').waitFor();
  await t.test('organization / home clears firm', async () => assert.equal(await page.getByText('South Example').count(), 0));
}

async function checkBrowserActivation(t: TestContext, host: ActivationHost,
  access: OrganizationRequest, proof: string, driver: string) {
  const browser = await openActivationBrowser(host, proof, driver);
  try {
    await verifyWorkAccount(t, host, browser);
    const cookie = await acceptInvitation(t, host.origin, browser);
    const invite = browser.button('Invite a Firm Member');
    assert.ok(await invite.isVisible() && await invite.isEnabled(), 'South / invitation action required before issuing');
    await browser.captureHome('enabled');
    await inviteStaff(t, host, browser);
    await retryLostResend(t, host.origin, browser);
    await signOutAcrossTabs(t, host.origin, browser, access, cookie);
    await checkActivationInterruptions(t, host, browser, access);
  } finally {
    await browser.close();
  }
}

export { checkBrowserActivation };
