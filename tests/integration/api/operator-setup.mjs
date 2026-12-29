import assert from 'node:assert/strict';
import decodeQr from 'jsqr';
import { origin, setupKey } from '../fixtures/operator/identity.mjs';

const confirmationCases = [
  {
    label: 'decorated invalid code', capture: 'invalid', expected: 'The setup code wasn’t accepted.',
    setupError: { code: 400, status: 'INVALID_ARGUMENT', message: 'INVALID_CODE : fixture-private-detail' },
  },
  {
    label: 'expired enrollment', capture: 'expired', expected: 'Setup expired.',
    setupError: { code: 400, message: 'SESSION_EXPIRED' },
  },
  {
    label: 'existing factor', capture: 'factor', expected: 'An authentication method is already registered. Stop setup',
    link: 'Return to sign-in',
    setupError: { code: 400, message: 'SECOND_FACTOR_EXISTS : fixture-private-detail' },
  },
  {
    label: 'account restriction', capture: 'restricted', expected: 'This account can’t complete setup.',
    link: 'Return to sign-in',
    setupError: { code: 400, message: 'USER_DISABLED : fixture-private-detail' },
  },
  {
    label: 'rate limit', capture: 'throttled', expected: 'Too many setup attempts.',
    link: 'Return to sign-in',
    setupError: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'TOO_MANY_ATTEMPTS_TRY_LATER : fixture-private-detail' },
  },
  {
    label: 'unspecified rejection', capture: 'rejected', expected: 'Google rejected the setup request.',
    link: 'Return to sign-in',
    setupError: { code: 400, message: 'INVALID_ARGUMENT : fixture-private-detail' },
  },
  {
    label: 'interrupted reply', capture: 'uncertain', expected: 'We couldn’t confirm setup.',
    setupError: 'interrupted',
  },
  {
    label: 'malformed reply', expected: 'We couldn’t confirm setup.',
    setupError: { code: 400, details: 'fixture-private-detail' },
  },
];

const privateDetail = /fixture-private-detail|INVALID_CODE|INVALID_ARGUMENT|SESSION_EXPIRED|SECOND_FACTOR_EXISTS|USER_DISABLED|TOO_MANY_ATTEMPTS_TRY_LATER|RESOURCE_EXHAUSTED/;

// Only retain flags, never request bodies, console messages or decoded credentials.
function watchSetup(page) {
  const evidence = { unexpectedRequest: false, exposed: false, browserError: false };
  function inspect(text) {
    if (privateDetail.test(text) || text.includes(setupKey) || text.includes('otpauth:')) evidence.exposed = true;
  }
  page.on('pageerror', error => inspect(error.message));
  page.on('console', message => {
    inspect(message.text());
    if (message.type() === 'error') evidence.browserError = true;
  });
  page.on('request', request => {
    const url = new URL(request.url());
    const local = url.origin === origin && (url.pathname.startsWith('/internal/sign-in/assets/') ||
      ['/internal/sign-in', '/internal/sign-in/config', '/internal/sign-in/setup'].includes(url.pathname));
    const provider = url.origin === 'https://identitytoolkit.googleapis.com' &&
      ['/v1/accounts:signInWithPassword', '/v2/accounts/mfaEnrollment:start',
        '/v2/accounts/mfaEnrollment:finalize'].includes(url.pathname);
    if (!local && !provider) evidence.unexpectedRequest = true;
    inspect(request.url() + JSON.stringify(request.headers()) + request.postData());
  });
  return evidence;
}

async function submitSetup(page) {
  const code = page.getByLabel('Setup code');
  await code.fill('123456');
  await code.press('Enter');
}

async function verifyQr(t, page) {
  const qr = page.getByRole('img', { name: 'Authenticator setup QR code', exact: true });
  assert.ok(await qr.isVisible(), 'The named QR must be visible before capture');
  const pixels = await qr.evaluate(canvas => {
    const { width, height } = canvas;
    const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    return { width, height, rgba: Array.from(data) };
  });
  const decoded = decodeQr(new Uint8ClampedArray(pixels.rgba), pixels.width, pixels.height);
  const expected = 'otpauth://totp/Principle%20Staging:operator%2Bsetup%40example.test' +
    '?secret=' + setupKey + '&issuer=Principle%20Staging&algorithm=SHA1&digits=6&period=30';
  await t.test('scanning the canvas gives the bound account, unpadded key and provider parameters', () =>
    assert.ok(decoded?.data === expected));
  await t.test('the page never puts a TOTP URI into markup', async () =>
    assert.ok(!(await page.content()).includes('otpauth:')));
  await t.test('the setup page leaves web storage empty', async () =>
    assert.equal(await page.evaluate(() => globalThis.localStorage.length + globalThis.sessionStorage.length), 0));
}

async function verifyExit(t, page) {
  // Observe the previous page after its own pagehide handler. Carry only a
  // boolean across navigation so a clean new document cannot hide stale pixels.
  const canvas = page.locator('canvas');
  await canvas.waitFor();
  await canvas.evaluate(surface => {
    globalThis.addEventListener('pagehide', () => {
      globalThis.sessionStorage.setItem('fixture-qr-cleared', String(surface.width === 0 && !surface.isConnected));
    }, { once: true });
  });
  await page.getByRole('link', { name: 'Start over' }).press('Enter');
  await page.getByLabel('Password').waitFor();
  await t.test('page exit cleared the previous canvas', async () =>
    assert.equal(await page.evaluate(() => globalThis.sessionStorage.getItem('fixture-qr-cleared')), 'true'));
  await t.test('a fresh password page contains no setup material', async () =>
    assert.equal(await page.locator('canvas, #setup-key').count(), 0));
}

async function verifyRejection(t, page, posts, { expected, capture, link = 'Start over' }, evidence, snapshot) {
  const alert = page.getByRole('alert');
  await alert.waitFor();
  const text = await alert.textContent();
  await t.test('the alert identifies only the confirmed outcome', () =>
    assert.ok(text.startsWith(expected)));
  const body = await page.locator('body').innerText();
  assert.ok(!privateDetail.test(body) && !body.includes(setupKey), 'Keep private data off screen before capture');
  await t.test('provider details stay out of console and network requests', () =>
    assert.equal(evidence.exposed, false));
  await t.test('failed confirmation makes no requests to other services', () =>
    assert.equal(evidence.unexpectedRequest, false));
  await t.test('neither credential remains after confirmation fails', async () =>
    assert.equal(await page.locator('canvas, #setup-key').count(), 0));
  await t.test('one write attempt and no session request', () => assert.deepEqual(posts, [
    '/v1/accounts:signInWithPassword', '/internal/sign-in/setup', '/v2/accounts/mfaEnrollment:start',
    '/internal/sign-in/setup', '/v2/accounts/mfaEnrollment:finalize',
  ]));
  if (capture) {
    assert.equal(await page.locator('canvas, input, textarea').count(), 0, 'Only capture a cleared confirmation form');
    await snapshot(page, 'operator-setup-' + capture);
  }
  await page.setViewportSize({ width: 320, height: 400 });
  await page.evaluate(() => { globalThis.document.documentElement.style.fontSize = '200%'; });
  await t.test('recovery guidance fits a narrow screen with enlarged text', async () =>
    assert.equal(await page.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth), true));
  const recovery = page.getByRole('link', { name: link, exact: true });
  assert.equal(await recovery.count(), 1, 'Expected one recovery link labelled ' + link + ' before pressing Enter');
  await recovery.press('Enter');
  await page.getByLabel('Password').waitFor();
  await t.test('recovery requires the password before another setup', async () =>
    assert.equal(await page.locator('canvas, #setup-key').count(), 0));
}

export { confirmationCases, submitSetup, verifyExit, verifyQr, verifyRejection, watchSetup };
