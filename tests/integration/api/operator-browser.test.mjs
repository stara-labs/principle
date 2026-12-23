import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { checkOperatorIssuer, registerOperator } from './operator-issuer.ts';
import { origin, serveOperator } from '../fixtures/operator/identity.mjs';

async function snapshot(page, state) {
  if (process.env.CAPTURE_OPERATOR !== '1') return;
  const root = 'docs/engineering/evidence/pri-84/';
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    await page.evaluate(() => globalThis.document.fonts.ready);
    await page.screenshot({ path: root + state + '-' + colorScheme + '.jpg', quality: 88, fullPage: true });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

async function signIn(t, page) {
  await page.goto(origin + '/internal/sign-in');
  const password = page.getByLabel('Password');
  await password.waitFor();
  await t.test('sign-in loads the local Inter typeface', async () => {
    const loaded = await page.evaluate(async () => {
      const fonts = globalThis.document.fonts;
      await fonts.ready;
      return Array.from(fonts).some(font => font.family.includes('Inter Variable') && font.status === 'loaded');
    });
    assert.equal(loaded, true);
  });
  await snapshot(page, 'operator-sign-in');
  await password.fill('fixture');
  await password.press('Enter');
  const code = page.getByLabel('Authenticator code');
  await code.waitFor();
  await t.test('keyboard focus advances to the authenticator', async () =>
    assert.equal(await code.evaluate(el => el.matches(':focus')), true));
  await snapshot(page, 'operator-code');
  await page.setViewportSize({ width: 320, height: 640 });
  await t.test('authenticator fits a narrow screen', async () =>
    assert.equal(await page.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth), true));
  await page.setViewportSize({ width: 1280, height: 800 });
  await code.fill('012345');
  await code.press('Enter');
  await page.waitForURL(origin + '/internal/onboarding');
  await page.getByText('No current verified assignments.').waitFor();
  await snapshot(page, 'operator-home');
}

async function checkBrowser(t, fixture) {
  const binding = await registerOperator(t, fixture.admin);
  const { chromium } = await import(process.env.INVITE_BROWSER);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await serveOperator(t, context, binding, fixture);
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const initial = await page.goto(origin + '/internal/onboarding');
  await t.test('IAP alone cannot read the panel', () => assert.equal(initial.status(), 403));
  await signIn(t, page);
  await t.test('verified operator reaches the protected panel', async () =>
    assert.equal(await page.getByRole('heading').textContent(), 'First administrator invitations'));
  const [session] = await context.cookies();
  assert.equal(session?.name, '__Host-operator', 'operator cookie required for sign-out');
  await t.test('session stays outside JavaScript', () => assert.equal(session.httpOnly, true));
  await t.test('operator cookie requires TLS', () => assert.equal(session.secure, true));
  await t.test('operator cookie is same-site only', () => assert.equal(session.sameSite, 'Strict'));
  await page.getByRole('link', { name: 'Sign out' }).click();
  const confirm = page.getByRole('button', { name: 'Sign out' });
  await confirm.waitFor();
  await snapshot(page, 'operator-sign-out');
  await confirm.click();
  await page.getByLabel('Password').waitFor();
  await t.test('logout clears the browser cookie', async () => assert.equal((await context.cookies()).length, 0));
  await context.clearCookies();
  // A second tab can still have the confirmation open when the cookie expires.
  await page.goto(origin + '/internal/sign-in/logout');
  await page.getByRole('button', { name: 'Sign out' }).click();
  const alert = page.getByRole('alert');
  await alert.waitFor();
  await t.test('absent cookie never confirms sign-out', async () =>
    assert.match(await alert.textContent(), /couldn’t confirm sign-out/));
  await snapshot(page, 'operator-recovery');
  await page.getByRole('link', { name: 'Return to sign-in' }).press('Enter');
  await page.getByLabel('Password').waitFor();
  await t.test('unconfirmed sign-out offers keyboard recovery', () =>
    assert.equal(page.url(), origin + '/internal/sign-in'));
  await context.addCookies([session]);
  const ended = await page.goto(origin + '/internal/onboarding');
  await t.test('recorded revocation denies the previous session', () => assert.equal(ended.status(), 403));
}

test('dedicated operator identity on disposable PostgreSQL 17', async t => {
  const { FIXTURE_PORT, FIXTURE_PASSWORD, FIXTURE_SYSTEM } = process.env;
  if (!FIXTURE_PORT || !FIXTURE_PASSWORD || !FIXTURE_SYSTEM) throw Error('Missing disposable cluster');
  const admin = new pg.Pool({
    host: '127.0.0.1', port: Number(FIXTURE_PORT), user: 'postgres', database: 'principle_staging',
    password: FIXTURE_PASSWORD, connectionTimeoutMillis: 5000,
  });
  t.after(() => admin.end());
  const { rows } = await admin.query('SELECT system_identifier FROM pg_control_system()');
  assert.equal(rows[0].system_identifier, FIXTURE_SYSTEM, 'Only the new disposable cluster may run this test');
  await checkOperatorIssuer(t, admin, checkBrowser);
});
