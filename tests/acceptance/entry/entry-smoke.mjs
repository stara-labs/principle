import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import axe from 'axe-core';

const server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
await server.listen();
let browser;
try {
  browser = await chromium.launch();
  for (const [width, colorScheme] of [[320, 'dark'], [320, 'light'], [1280, 'dark'], [1280, 'light']]) {
    const page = await browser.newPage({ viewport: { width, height: 720 }, colorScheme });
    for (const reason of ['enrollment', 'provider', 'session', 'wrong-firm', 'invitation']) {
      await page.goto(server.resolvedUrls.local[0] + 'tests/acceptance/entry/entry-smoke.html?case=' + reason);
      await page.waitForSelector('h1:focus', { timeout: 10000 });
      await page.evaluate(() => document.fonts.ready);
      const metrics = await page.evaluate(() => {
        const [title, instruction] = document.querySelectorAll('h1, p');
        const action = document.querySelector('button');
        const type = element => {
          const style = getComputedStyle(element);
          return [style.fontSize, style.lineHeight, style.fontWeight];
        };
        return {
          title: type(title), instruction: type(instruction), action: type(action),
          gap: instruction.getBoundingClientRect().top - title.getBoundingClientRect().bottom,
          muted: getComputedStyle(instruction).color !== getComputedStyle(title).color,
          height: action.getBoundingClientRect().height,
          padding: getComputedStyle(action).paddingInlineStart,
        };
      });
      assert.deepEqual(metrics, {
        title: ['13px', '16px', '500'], instruction: ['12px', '15px', '450'],
        action: ['12px', '16px', '500'], gap: 3, muted: true, height: 28, padding: '10px',
      });
      const instruction = await page.locator('p').first().innerText();
      let description = instruction;
      if (reason === 'invitation') {
        assert.match(instruction, /ask your firm administrator for a new invitation/);
        const contact = await page.locator('p').nth(1).innerText();
        assert.match(contact, /Principle onboarding contact/);
        assert.equal(await page.locator('main > h1 + p + p + button').count(), 1);
        description += ' ' + contact;
        assert.equal(await page.locator('a, form, input').count(), 0);
      }
      const cdp = await page.context().newCDPSession(page);
      const { nodes } = await cdp.send('Accessibility.getFullAXTree');
      assert.equal(nodes.find(node => node.role.value === 'heading')?.description?.value, description);
      await cdp.detach();
      await page.addScriptTag({ content: axe.source });
      const violations = await page.evaluate(async () => (await window.axe.run()).violations.map(v => v.id));
      assert.deepEqual(violations, []);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.keyboard.press('Tab');
      assert.equal(await page.locator('button:focus-visible').count(), 1);
      await page.keyboard.press('Shift+Tab');
      await page.locator('h1').focus();
      await page.addStyleTag({ content: 'html { font-size: 200% }' });
      assert.equal(await page.locator('button').evaluate(el => getComputedStyle(el).fontSize), '24px');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll('main *')].every(el => el.scrollHeight <= el.clientHeight)));
      const action = page.locator('button');
      const label = await action.textContent();
      await action.evaluate(el => { el.textContent = 'Return to the start of the sign-in process'; });
      assert.ok(await action.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
      await action.evaluate((el, text) => { el.textContent = text; }, label);
      await page.emulateMedia({ forcedColors: 'active' });
      await page.keyboard.press('Tab');
      assert.equal(await page.locator('button:focus').count(), 1);
      assert.ok(await page.locator('button').evaluate(el =>
        matchMedia('(forced-colors: active)').matches && getComputedStyle(el).outlineStyle === 'solid'));
      await page.keyboard.press('Enter');
      await page.emulateMedia({ forcedColors: 'none' });
      await page.getByText('Fresh sign-in fixture').waitFor({ timeout: 2000 });
      console.log(width, colorScheme, reason, 'passed');
    }
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
