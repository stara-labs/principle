import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { secondOperator } from './second-operator.mjs';
import { checkOperatorIssuer, registerOperator } from './operator-issuer.ts';
import { testFirmFlow } from './operator-test-firms.mjs';
import { inviteAdministrator, verifyAfterInterruption } from './operator-invitations.mjs';
import { confirmationCases, submitSetup, verifyExit, verifyQr, verifyRejection, watchSetup } from './operator-setup.mjs';
import { origin, serveOperator, setupKey } from '../fixtures/operator/identity.mjs';

const keySelector = 'textarea#setup-key';

async function snapshot(page, state) {
  const capture = process.env.CAPTURE_OPERATOR;
  const setupState = state === 'operator-setup' || confirmationCases.some(item =>
    item.capture && state === 'operator-setup-' + item.capture);
  const testFirm = capture === 'test-firm' && state === 'operator-test-firm';
  if (!testFirm && capture !== '1' && !(capture === 'setup' && setupState)) return;
  const root = 'docs/engineering/evidence/pri-84/';
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    await page.evaluate(() => globalThis.document.fonts.ready);
    await page.screenshot({
      path: root + state + '-' + colorScheme + '.jpg', quality: 88, fullPage: true,
      mask: [page.locator(keySelector), page.locator('canvas')], maskColor: '#777777',
    });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

async function openOperator(t, browser, fixture, { setup = false, otherAccount = false, setupError } = {}) {
  const binding = await registerOperator(t, fixture.admin, setup ? 'operator+setup@example.test' : undefined);
  if (setup) binding.setupExpiresAt = Math.floor(Date.now() / 1000) + 600;
  const account = { uid: otherAccount ? 'another-operator' : binding.uid, enrolled: !setup, setupError };
  const context = await browser.newContext({ serviceWorkers: 'block' });
  t.after(() => context.close());
  await serveOperator(t, context, binding, fixture, account);
  context.setDefaultTimeout(10000);
  const page = await context.newPage();
  return { actor: binding.actor, context, page, posts: recordPosts(page) };
}

function recordPosts(page) {
  const posts = [];
  page.on('request', request => {
    if (request.method() === 'POST') posts.push(new URL(request.url()).pathname);
  });
  return posts;
}

async function submitPassword(page) {
  const password = page.getByLabel('Password');
  await password.fill('fixture');
  await password.press('Enter');
}

async function submitChallenge(page) {
  const code = page.getByLabel('Authenticator code');
  await code.fill('012345');
  await code.press('Enter');
  await page.waitForURL(origin + '/internal/onboarding');
  await page.getByText('No current assignments.').waitFor();
}

async function signIn(t, page) {
  await page.goto(origin + '/internal/sign-in');
  await page.getByLabel('Password').waitFor();
  await t.test('sign-in loads the local Inter typeface', async () => {
    const loaded = await page.evaluate(async () => {
      const fonts = globalThis.document.fonts;
      await fonts.ready;
      return Array.from(fonts).some(font => font.family.includes('Inter Variable') && font.status === 'loaded');
    });
    assert.equal(loaded, true);
  });
  await snapshot(page, 'operator-sign-in');
  await submitPassword(page);
  const code = page.getByLabel('Authenticator code');
  await code.waitFor();
  await t.test('keyboard focus advances to the authenticator', async () =>
    assert.equal(await code.evaluate(el => el.matches(':focus')), true));
  await t.test('returning operators never see a setup QR', async () =>
    assert.equal(await page.locator('canvas').count(), 0));
  await snapshot(page, 'operator-code');
  await page.setViewportSize({ width: 320, height: 640 });
  await t.test('authenticator fits a narrow screen', async () =>
    assert.equal(await page.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth), true));
  await page.setViewportSize({ width: 1280, height: 800 });
  await submitChallenge(page);
  await snapshot(page, 'operator-home');
}

async function mismatchedAccount(t, browser, fixture) {
  const { page, posts } = await openOperator(t, browser, fixture, { setup: true, otherAccount: true });
  await page.goto(origin + '/internal/sign-in');
  await submitPassword(page);
  await page.getByRole('alert').waitFor();
  await t.test('a different signed UID stops at the issuer before Google enrollment', () =>
    assert.deepEqual(posts, ['/v1/accounts:signInWithPassword', '/internal/sign-in/setup']));
  await t.test('denial leaves no setup QR', async () => assert.equal(await page.locator('canvas').count(), 0));
  await t.test('denial leaves no setup key on screen', async () =>
    assert.equal(await page.locator(keySelector).count(), 0));
}

async function startSetup(page) {
  await page.goto(origin + '/internal/sign-in');
  await submitPassword(page);
  await page.getByRole('heading', { name: 'Set up your authenticator' }).waitFor();
}

async function expiredSetup(t, browser, fixture) {
  const { context, page, posts } = await openOperator(t, browser, fixture, { setup: true });
  await page.clock.install();
  await startSetup(page);
  await t.test('sign-in identifies staging in the top banner', async () =>
    assert.equal(await page.locator('#root > strong').textContent(), 'Staging'));
  await page.getByLabel('Setup code').press('Shift+Tab');
  await t.test('Shift+Tab reaches the manual setup key', async () =>
    assert.equal(await page.locator(keySelector).evaluate(el => el.matches(':focus')), true));

  const beforeExpiry = posts.length;
  await page.clock.fastForward(301_000);
  await page.getByRole('alert').filter({ hasText: 'Setup expired.' }).waitFor();
  await t.test('expiry removes the setup QR', async () => assert.equal(await page.locator('canvas').count(), 0));
  await t.test('expiry removes the focused setup key', async () =>
    assert.equal(await page.locator(keySelector).count(), 0));
  await t.test('expiry sends no further request to enroll or sign in', () =>
    assert.equal(posts.length, beforeExpiry));
  await t.test('expiry leaves the operator without a cookie', async () =>
    assert.equal((await context.cookies()).length, 0));
}

async function verifySetupScreen(t, page) {
  const key = page.locator(keySelector);
  const code = page.getByLabel('Setup code');
  await key.waitFor();
  assert.ok(await key.inputValue() === setupKey, 'The supplied key must be inside the masked field before capture');
  assert.ok(await code.inputValue() === '', 'Only capture the empty setup field');
  await verifyQr(t, page);
  await t.test('the desktop setup key field is at least 80px tall', async () =>
    assert.ok(await key.evaluate(el => el.getBoundingClientRect().height) >= 80));
  await snapshot(page, 'operator-setup');

  await page.setViewportSize({ width: 320, height: 400 });
  await page.evaluate(() => { globalThis.document.documentElement.style.fontSize = '200%'; });
  const heading = page.getByRole('heading', { name: 'Set up your authenticator', level: 1 });
  await t.test('setup begins with focus on the instructions heading', async () =>
    assert.equal(await heading.evaluate(el => el.matches(':focus')), true));
  await page.keyboard.press('Tab');
  await t.test('Tab reaches the labeled setup key before the code', async () =>
    assert.equal(await key.and(page.getByLabel('Setup key', { exact: true })).evaluate(el => el.matches(':focus')), true));
  await t.test('the setup key is read-only', async () =>
    assert.equal(await key.evaluate(el => el.readOnly), true));
  await page.keyboard.press('ControlOrMeta+a');
  await t.test('select all reaches the entire key without using the clipboard', async () =>
    assert.deepEqual(await key.evaluate(el => [el.selectionStart, el.selectionEnd]), [0, setupKey.length]));
  await page.keyboard.press('Tab');
  await t.test('Tab advances from the key to the setup code', async () =>
    assert.equal(await code.evaluate(el => el.matches(':focus')), true));
  await page.emulateMedia({ forcedColors: 'active' });
  await t.test('the setup key fits on a narrow screen', async () =>
    assert.equal(await page.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth), true));
  await t.test('setup confirmation remains available in forced colors', async () =>
    assert.equal(await page.getByRole('button', { name: 'Confirm setup' }).isVisible(), true));
  await submitSetup(page);
  await page.getByText('Authenticator added. Sign in again with your password and a new code.').waitFor();
  await page.emulateMedia({ forcedColors: 'none' });
  await page.evaluate(() => { globalThis.document.documentElement.style.fontSize = ''; });
  await page.setViewportSize({ width: 1280, height: 800 });
}

async function firstAuthenticator(t, browser, fixture) {
  const { actor, context, page, posts } = await openOperator(t, browser, fixture, { setup: true });
  // Both tabs see the same unenrolled account. Only one can still qualify
  // after the other finishes, so keep their checks in the same context.
  const pending = await context.newPage();
  await startSetup(pending);
  await page.bringToFront();
  const evidence = watchSetup(page);
  await startSetup(page);
  await verifySetupScreen(t, page);
  await t.test('setup makes no request to any other service', () => assert.equal(evidence.unexpectedRequest, false));
  await t.test('the key and QR URI stay out of requests and logs', () => assert.equal(evidence.exposed, false));
  await t.test('the browser reports no setup or CSP errors', () => assert.equal(evidence.browserError, false));
  await t.test('the issuer rechecks before each enrollment step without a session request', () =>
    assert.deepEqual(posts, [
      '/v1/accounts:signInWithPassword', '/internal/sign-in/setup', '/v2/accounts/mfaEnrollment:start',
      '/internal/sign-in/setup', '/v2/accounts/mfaEnrollment:finalize',
    ]));
  await t.test('setup never navigates to the panel', () => assert.equal(page.url(), origin + '/internal/sign-in'));
  assert.equal(await page.locator('canvas').count(), 0, 'Setup QR must be removed before capturing confirmation');
  assert.equal(await page.locator(keySelector).count(), 0, 'Setup key must be removed before capturing confirmation');
  await t.test('setup sets no operator cookie', async () => assert.equal((await context.cookies()).length, 0));
  await t.test('setup creates no database session for this operator', async () => {
    const rows = await fixture.admin.query('SELECT FROM firm_access.operator_sessions WHERE actor_id = $1', [actor]);
    assert.equal(rows.rowCount, 0);
  });
  const password = page.getByLabel('Password');
  assert.equal(await password.inputValue() === '', true, 'A fresh password must be required before continuing');
  await snapshot(page, 'operator-setup-complete');

  const pendingPosts = recordPosts(pending);
  await submitSetup(pending);
  await pending.getByRole('alert').waitFor();
  await t.test('the stale tab stops at the issuer without submitting another enrollment', () =>
    assert.deepEqual(pendingPosts, ['/internal/sign-in/setup']));
  await t.test('the stale tab clears the QR on denial', async () => assert.equal(await pending.locator('canvas').count(), 0));
  await t.test('the stale tab clears the setup key on denial', async () =>
    assert.equal(await pending.locator(keySelector).count(), 0));

  // Stay in the same tab. A reload could conceal stale setup state.
  const afterSetup = posts.length;
  await submitPassword(page);
  await submitChallenge(page);
  await t.test('only fresh password and TOTP open a panel session', () =>
    assert.deepEqual(posts.slice(afterSetup), [
      '/v1/accounts:signInWithPassword', '/v2/accounts/mfaSignIn:finalize', '/internal/sign-in/session',
    ]));
}

async function manualSetup(t, browser, fixture) {
  const { page } = await openOperator(t, browser, fixture, { setup: true });
  await page.addInitScript(() => { globalThis.HTMLCanvasElement.prototype.getContext = () => null; });
  await startSetup(page);
  await t.test('an unavailable canvas leaves no visible QR prompt', async () =>
    assert.equal(await page.getByRole('img', { name: 'Authenticator setup QR code' }).isVisible(), false));
  await t.test('the unpadded setup key is usable without a canvas', async () =>
    assert.ok(await page.locator(keySelector).inputValue() === setupKey));
  await submitSetup(page);
  await page.getByLabel('Password').waitFor();
  await t.test('manual setup also requires fresh sign-in', async () =>
    assert.ok((await page.getByRole('status').textContent()).includes('Authenticator added.')));
}

async function abandonSetup(t, browser, fixture) {
  const { page } = await openOperator(t, browser, fixture, { setup: true });
  await startSetup(page);
  await verifyExit(t, page);
}

async function interruptedVerification(t, browser, fixture) {
  const { actor, page, posts } = await openOperator(t, browser, fixture);
  await page.goto(origin + '/internal/sign-in');
  await submitPassword(page);
  await submitChallenge(page);
  await verifyAfterInterruption(t, page, fixture.admin, actor, posts);
}

async function returningOperator(t, browser, fixture) {
  const { actor, context, page, posts } = await openOperator(t, browser, fixture);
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
  await inviteAdministrator(t, page, fixture.admin, actor, posts, snapshot);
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

async function checkBrowser(t, fixture) {
  const { chromium } = await import(process.env.INVITE_BROWSER);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  await t.test('setup must match the approved operator', child => mismatchedAccount(child, browser, fixture));
  await t.test('idle setup expires without access', child => expiredSetup(child, browser, fixture));
  await t.test('first authenticator and fresh sign-in', child => firstAuthenticator(child, browser, fixture));
  await t.test('manual setup without QR support', child => manualSetup(child, browser, fixture));
  await t.test('abandon setup', child => abandonSetup(child, browser, fixture));
  for (const scenario of confirmationCases) {
    await t.test('setup recovery after ' + scenario.label, async child => {
      const { page, posts } = await openOperator(child, browser, fixture, { setup: true, setupError: scenario.setupError });
      const evidence = watchSetup(page);
      await startSetup(page);
      await submitSetup(page);
      await verifyRejection(child, page, posts, scenario, evidence, snapshot);
      if (scenario.setupError === 'interrupted') {
        await submitPassword(page);
        await page.getByLabel('Authenticator code').waitFor();
        await child.test('a fresh password finds the existing factor without a second enrollment', () =>
          assert.equal(posts.filter(path => path === '/v2/accounts/mfaEnrollment:finalize').length, 1));
      }
    });
  }
  await t.test('lost verification reply', child => interruptedVerification(child, browser, fixture));
  await t.test('new test firm through the staging panel', async child => {
    const operator = await openOperator(child, browser, fixture);
    await operator.page.clock.install();
    await signIn(child, operator.page);
    await testFirmFlow(child, operator, fixture.admin, snapshot);
  });
  await t.test('two named operators', child => secondOperator(child, browser, fixture, {
    startSetup, submitPassword, submitChallenge,
  }));
  await t.test('returning operator, invitation and sign-out', child => returningOperator(child, browser, fixture));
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
