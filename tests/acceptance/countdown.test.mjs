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

test('keyboard continuation with reordered server responses', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const idle = { deadline: 'idle', remainingMs: 90_000 };
  for (const outcome of ['absolute', 'uncertain', 'continued', 'expired', 'focused-expiry']) {
    await t.test(outcome, async t => {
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
      const answer = async (i, result) => {
        await page.waitForFunction(i => window.calls.length > i, i, { polling: 25 });
        await page.evaluate(([i, result]) => window.calls[i].resolve(result), [i, result]);
      };
      const expires = outcome === 'expired' || outcome === 'focused-expiry';
      await answer(0, expires ? { ...idle, remainingMs: 2000 } : idle);
      await button.waitFor();
      await t.test('work keeps focus', async () => assert.equal(await page.evaluate(() => document.activeElement.tagName), 'INPUT'));
      await page.evaluate(() => {
        const status = document.querySelector('[role=status]');
        window.messages = [status.textContent];
        new MutationObserver(() => window.messages.push(status.textContent))
          .observe(status, { childList: true, characterData: true, subtree: true });
      });
      const focused = () => page.evaluate(() => document.activeElement.getAttribute('aria-label'));
      if (expires) {
        if (outcome === 'focused-expiry') await page.keyboard.press('Tab');
        await page.clock.runFor(2000);
        await button.waitFor({ state: 'detached' });
        await answer(1, null);
        await status.filter({ hasText: 'couldn’t verify' }).waitFor();
        await t.test('focus after expiry', async () => assert.equal(await focused(), outcome === 'expired' ? 'Work' : 'Session'));
        await t.test('expiry only reads', async () => assert.deepEqual(await calls(), ['read', 'read']));
        return;
      }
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
      const width = await button.evaluate(el => el.offsetWidth);
      await page.keyboard.press(outcome === 'continued' ? 'Space' : 'Enter');
      await status.filter({ hasText: 'Continuing' }).waitFor();
      await t.test('pending action disabled', async () => assert.ok(await button.isDisabled()));
      const pending = await button.evaluate(el => ({ width: el.offsetWidth, focus: document.activeElement === el }));
      await t.test('stable pending width', () => assert.equal(pending.width, width));
      await t.test('pending action keeps focus', () => assert.ok(pending.focus));
      await page.keyboard.press('Enter');
      await t.test('one write', async () => assert.deepEqual(await calls(), ['read', 'read', 'write']));
      if (outcome === 'uncertain') {
        await answer(2, null);
        await status.filter({ hasText: 'Checking' }).waitFor();
        await answer(1, idle);
        await page.clock.runFor(1000);
        await t.test('stale poll cannot restore action', async () => assert.equal(await button.count(), 0));
        await t.test('checking message survives stale poll', async () => assert.match(await status.textContent(), /Checking/));
        await answer(3, null);
        await status.filter({ hasText: 'couldn’t verify' }).waitFor();
        await t.test('one fresh read', async () => assert.deepEqual(await calls(), ['read', 'read', 'write', 'read']));
      } else {
        await answer(2, outcome === 'absolute' ? { deadline: 'absolute', remainingMs: 120_000 }
          : { deadline: 'idle', remainingMs: 3_600_000 });
        const expected = outcome === 'absolute' ? 'Sign in again' : 'Session continued';
        await status.filter({ hasText: expected }).waitFor();
        await answer(1, idle);
        await page.clock.runFor(1000);
        await t.test('new result survives stale poll', async () => assert.ok((await status.textContent()).includes(expected)));
        await t.test('no extra write', async () => assert.deepEqual(await calls(), ['read', 'read', 'write']));
      }
      await t.test('action removed', async () => assert.equal(await button.count(), 0));
      await t.test('focus after removal', async () => assert.equal(await focused(), 'Session'));
      const messages = await page.evaluate(() => window.messages);
      await t.test('one idle warning', () => assert.equal(messages.filter(text => text.includes('inactivity')).length, 1));
      await t.test('distinct announcements', () => assert.equal(new Set(messages).size, messages.length));
    });
  }
});
