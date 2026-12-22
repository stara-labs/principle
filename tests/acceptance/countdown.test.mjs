import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

// Run the copied test from the repository root with Playwright in a temporary directory.
const { build } = await import(pathToFileURL(resolve('node_modules/vite/dist/node/index.js')));
const { output } = await build({
  configFile: false, logLevel: 'error',
  build: {
    write: false, assetsInlineLimit: Infinity,
    rollupOptions: { input: 'tests/integration/fixtures/countdown/browser.tsx', output: { format: 'es' } },
  },
});

const requestIndex = { initial: 0, poll: 1, continuation: 2, freshRead: 3 };
const idle = { deadline: 'idle', remainingMs: 90_000 };

test('keyboard continuation with reordered server responses', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const outcome of ['absolute', 'uncertain', 'continued', 'expired', 'focused-expiry']) {
    await t.test(outcome, async t => {
      const session = await openCountdown(t, browser);
      const expires = outcome === 'expired' || outcome === 'focused-expiry';
      await showWarning(t, session, expires ? { ...idle, remainingMs: 2000 } : idle);
      if (expires) return assertExpiry(t, session, outcome);

      await checkContinueControl(t, session);
      await submitContinue(t, session, outcome === 'continued' ? 'Space' : 'Enter');
      // The poll is still in flight when the write resolves.
      if (outcome === 'uncertain') await assertUncertainContinuation(t, session);
      else await assertConfirmedContinuation(t, session, outcome);
      await assertActionRemoved(t, session);
    });
  }
});

async function openCountdown(t, browser) {
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, reducedMotion: 'reduce' });
  t.after(() => page.close());
  page.setDefaultTimeout(3000);
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
  await page.setContent('<input style="max-width:80%" aria-label="Work" autofocus>');
  await page.locator('input').focus();
  await page.addStyleTag({ content: output.find(file => file.fileName.endsWith('.css')).source });
  await page.addScriptTag({ content: output.find(file => file.type === 'chunk').code });
  const button = page.getByRole('button', { name: 'Continue session' });
  const status = page.getByRole('status');
  const calls = () => page.evaluate(() => window.calls.map(call => call.kind));
  const answer = async (index, result) => {
    await page.waitForFunction(i => window.calls.length > i, index, { polling: 25 });
    await page.evaluate(([i, result]) => window.calls[i].resolve(result), [index, result]);
  };
  const focused = () => page.evaluate(() => document.activeElement.getAttribute('aria-label'));
  return { page, button, status, calls, answer, focused };
}

async function showWarning(t, { page, button, answer }, initial) {
  await answer(requestIndex.initial, initial);
  await button.waitFor();
  await t.test('work keeps focus', async () => assert.equal(await page.evaluate(() => document.activeElement.tagName), 'INPUT'));
  await page.evaluate(() => {
    const status = document.querySelector('[role=status]');
    window.messages = [status.textContent];
    new MutationObserver(() => window.messages.push(status.textContent))
      .observe(status, { childList: true, characterData: true, subtree: true });
  });
}

async function assertExpiry(t, { page, button, status, answer, focused, calls }, outcome) {
  if (outcome === 'focused-expiry') await page.keyboard.press('Tab');
  await page.clock.runFor(2000);
  await button.waitFor({ state: 'detached' });
  await answer(requestIndex.poll, null);
  await status.filter({ hasText: 'couldn’t verify' }).waitFor();
  await t.test('focus after expiry', async () => assert.equal(await focused(), outcome === 'expired' ? 'Work' : 'Session'));
  await t.test('expiry only reads', async () => assert.deepEqual(await calls(), ['read', 'read']));
}

async function checkContinueControl(t, { page, button, calls }) {
  await page.clock.runFor(30_000);
  await page.getByRole('timer').filter({ hasText: '1:00' }).waitFor();
  await t.test('poll only reads', async () => assert.deepEqual(await calls(), ['read', 'read']));
  await page.keyboard.press('Tab');
  await t.test('visible focus', async () => assert.ok(await button.evaluate(el => el.matches(':focus-visible'))));
  await t.test('focus outline', async () => assert.equal(await button.evaluate(el => getComputedStyle(el).outlineStyle), 'solid'));
  await t.test('button height', async () => assert.equal(await button.evaluate(el => el.offsetHeight), 28));
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  const scaled = await button.evaluate(el => ({
    size: getComputedStyle(el).fontSize, fits: el.scrollWidth <= el.clientWidth,
    viewport: document.documentElement.scrollWidth <= innerWidth,
  }));
  await t.test('text scaling', () => assert.equal(scaled.size, '24px'));
  await t.test('scaled label fits', () => assert.ok(scaled.fits));
  await t.test('scaled page fits', () => assert.ok(scaled.viewport));
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  await page.emulateMedia({ forcedColors: 'active' });
  await page.evaluate(() => { document.body.style.zoom = '200%'; });
  await t.test('forced colors page width', async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)));
  await t.test('zoomed status fits', async () => assert.ok(await page.evaluate(() =>
    document.querySelector('[role=status]').parentElement.getBoundingClientRect().right <= innerWidth)));
}

async function submitContinue(t, { page, button, status, calls }, key) {
  const width = await button.evaluate(el => el.offsetWidth);
  await page.keyboard.press(key);
  await status.filter({ hasText: 'Continuing' }).waitFor();
  await t.test('pending action disabled', async () => assert.ok(await button.isDisabled()));
  const pending = await button.evaluate(el => ({ width: el.offsetWidth, focus: document.activeElement === el }));
  await t.test('stable pending width', () => assert.equal(pending.width, width));
  await t.test('pending action keeps focus', () => assert.ok(pending.focus));
  await page.keyboard.press('Enter');
  await t.test('one write', async () => assert.deepEqual(await calls(), ['read', 'read', 'write']));
}

async function assertUncertainContinuation(t, { page, status, button, calls, answer }) {
  await answer(requestIndex.continuation, null);
  await status.filter({ hasText: 'Checking' }).waitFor();
  await answer(requestIndex.poll, idle);
  await page.clock.runFor(1000);
  await t.test('stale poll cannot restore action', async () => assert.equal(await button.count(), 0));
  await t.test('checking message survives stale poll', async () => assert.match(await status.textContent(), /Checking/));
  await answer(requestIndex.freshRead, null);
  await status.filter({ hasText: 'couldn’t verify' }).waitFor();
  await t.test('one fresh read', async () => assert.deepEqual(await calls(), ['read', 'read', 'write', 'read']));
}

async function assertConfirmedContinuation(t, { page, status, calls, answer }, outcome) {
  const { response, expected } = outcome === 'absolute'
    ? { response: { deadline: 'absolute', remainingMs: 120_000 }, expected: 'Sign in again' }
    : { response: { deadline: 'idle', remainingMs: 3_600_000 }, expected: 'Session continued' };
  await answer(requestIndex.continuation, response);
  await status.filter({ hasText: expected }).waitFor();
  await answer(requestIndex.poll, idle);
  await page.clock.runFor(1000);
  await t.test('new result survives stale poll', async () => assert.ok((await status.textContent()).includes(expected)));
  await t.test('no extra write', async () => assert.deepEqual(await calls(), ['read', 'read', 'write']));
}

async function assertActionRemoved(t, { page, button, focused }) {
  await t.test('action removed', async () => assert.equal(await button.count(), 0));
  await t.test('focus after removal', async () => assert.equal(await focused(), 'Session'));
  const messages = await page.evaluate(() => window.messages);
  await t.test('one idle warning', () => assert.equal(messages.filter(text => text.includes('inactivity')).length, 1));
  await t.test('distinct announcements', () => assert.equal(new Set(messages).size, messages.length));
}
