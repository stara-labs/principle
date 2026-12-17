import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import axe from 'axe-core';

const server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
await server.listen();
let browser;
try {
  browser = await chromium.launch();
  for (const width of [320, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 720 }, colorScheme: width === 320 ? 'dark' : 'light' });
    for (const reason of ['enrollment', 'provider', 'session', 'wrong-firm']) {
      await page.goto(server.resolvedUrls.local[0] + 'tests/acceptance/entry/entry-smoke.html?case=' + reason);
      await page.waitForSelector('h1:focus', { timeout: 10000 });
      await page.addScriptTag({ content: axe.source });
      const violations = await page.evaluate(async () => (await window.axe.run()).violations.map(v => v.id));
      assert.deepEqual(violations, []);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.keyboard.press('Tab');
      assert.equal(await page.locator('button:focus').count(), 1);
      await page.keyboard.press('Enter');
      await page.getByText('Fresh sign-in fixture').waitFor({ timeout: 2000 });
      console.log(width, reason, 'passed');
    }
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
