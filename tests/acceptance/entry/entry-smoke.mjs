import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import axe from 'axe-core';

test('entry recovery', async t => {
  const server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
  t.after(() => server.close());
  await server.listen();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, colorScheme] of [[320, 'dark'], [320, 'light'], [1280, 'dark'], [1280, 'light']]) {
    for (const reason of ['enrollment', 'provider', 'session', 'wrong-firm', 'invitation']) {
      await t.test([width, colorScheme, reason].join(' '), async t => {
        const page = await browser.newPage({ viewport: { width, height: 720 }, colorScheme });
        t.after(() => page.close());
        await page.goto(server.resolvedUrls.local[0] + 'tests/acceptance/entry/entry-smoke.html?case=' + reason);
        await page.waitForSelector('h1:focus', { timeout: 10000 });
        await page.evaluate(() => document.fonts.ready);

        await assertTypography(t, page);
        await assertRecoveryGuidance(t, page, reason);
        await assertKeyboardAndReflow(t, page);
        await assertForcedColorsRecovery(t, page);
      });
    }
  }
});

async function assertTypography(t, page) {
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
  const expected = {
    title: ['13px', '16px', '500'], instruction: ['12px', '15px', '450'],
    action: ['12px', '16px', '500'], gap: 3, muted: true, height: 28, padding: '10px',
  };
  for (const [key, value] of Object.entries(expected)) {
    await t.test(key, () => assert.deepEqual(metrics[key], value));
  }
}

async function assertRecoveryGuidance(t, page, reason) {
  const instruction = await page.locator('p').first().innerText();
  let description = instruction;
  if (reason === 'invitation') {
    await t.test('administrator guidance', () => assert.match(instruction, /ask your firm administrator for a new invitation/));
    const contact = await page.locator('p').nth(1).innerText();
    await t.test('onboarding contact', () => assert.match(contact, /Principle onboarding contact/));
    await t.test('action follows contact', async () => assert.equal(await page.locator('main > h1 + p + p + button').count(), 1));
    description += ' ' + contact;
    await t.test('no data entry', async () => assert.equal(await page.locator('a, form, input').count(), 0));
  }
  const cdp = await page.context().newCDPSession(page);
  try {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    await t.test('heading description', () => assert.equal(nodes.find(node => node.role.value === 'heading')?.description?.value, description));
  } finally {
    await cdp.detach();
  }
  await page.addScriptTag({ content: axe.source });
  const violations = await page.evaluate(async () => (await window.axe.run()).violations.map(v => v.id));
  await t.test('axe violations', () => assert.deepEqual(violations, []));
}

async function assertKeyboardAndReflow(t, page) {
  await t.test('viewport width', async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)));
  await page.keyboard.press('Tab');
  await t.test('visible tab focus', async () => assert.equal(await page.locator('button:focus-visible').count(), 1));
  await page.keyboard.press('Shift+Tab');
  await page.locator('h1').focus();
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await t.test('text scaling', async () => assert.equal(await page.locator('button').evaluate(el => getComputedStyle(el).fontSize), '24px'));
  await t.test('scaled width', async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)));
  await t.test('scaled height', async () => assert.ok(await page.evaluate(() =>
    [...document.querySelectorAll('main *')].every(el => el.scrollHeight <= el.clientHeight))));
  const action = page.locator('button');
  const label = await action.textContent();
  await action.evaluate(el => { el.textContent = 'Return to the start of the sign-in process'; });
  await t.test('long label width', async () => assert.ok(await action.evaluate(el => el.scrollWidth <= el.clientWidth)));
  await t.test('long label height', async () => assert.ok(await action.evaluate(el => el.scrollHeight <= el.clientHeight)));
  await action.evaluate((el, text) => { el.textContent = text; }, label);
}

async function assertForcedColorsRecovery(t, page) {
  const action = page.locator('button');
  await page.emulateMedia({ forcedColors: 'active' });
  await page.keyboard.press('Tab');
  await t.test('forced colors focus', async () => assert.equal(await page.locator('button:focus').count(), 1));
  await t.test('forced colors active', async () => assert.ok(await page.evaluate(() => matchMedia('(forced-colors: active)').matches)));
  await t.test('forced colors outline', async () => assert.equal(await action.evaluate(el => getComputedStyle(el).outlineStyle), 'solid'));
  await page.keyboard.press('Enter');
  await page.emulateMedia({ forcedColors: 'none' });
  await page.getByText('Fresh sign-in fixture').waitFor({ timeout: 2000 });
}
