import assert from 'node:assert/strict';
import decodeQr from 'jsqr';
import { origin, setupKey } from '../fixtures/operator/identity.mjs';

// Only retain flags, never request bodies, console messages or decoded credentials.
function watchSetup(page) {
  const evidence = { unexpectedRequest: false, exposed: false, browserError: false };
  function inspect(text) {
    if (text.includes(setupKey) || text.includes('otpauth:')) evidence.exposed = true;
  }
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

async function verifyRejection(t, page, posts, expected, captureFailure) {
  const alert = page.getByRole('alert');
  await alert.waitFor();
  const text = await alert.textContent();
  await t.test('the alert identifies only the confirmed outcome', () =>
    assert.ok(text.startsWith(expected)));
  await t.test('the provider detail stays off screen', () =>
    assert.ok(!text.includes('INVALID_') && !text.includes('SESSION_EXPIRED')));
  await t.test('neither credential remains after confirmation fails', async () =>
    assert.equal(await page.locator('canvas, #setup-key').count(), 0));
  await t.test('one write attempt and no session request', () => assert.deepEqual(posts, [
    '/v1/accounts:signInWithPassword', '/internal/sign-in/setup', '/v2/accounts/mfaEnrollment:start',
    '/internal/sign-in/setup', '/v2/accounts/mfaEnrollment:finalize',
  ]));
  if (captureFailure) {
    assert.equal(await page.locator('canvas, input, textarea').count(), 0, 'Only capture a cleared confirmation form');
    await captureFailure(page, 'operator-setup-invalid');
  }
  await page.getByRole('link', { name: 'Start over' }).press('Enter');
  await page.getByLabel('Password').waitFor();
  await t.test('starting over requires the password before another setup', async () =>
    assert.equal(await page.locator('canvas, #setup-key').count(), 0));
}

export { verifyExit, verifyQr, verifyRejection, watchSetup };
