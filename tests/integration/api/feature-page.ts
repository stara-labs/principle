import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Scenario } from '../fixtures/access/firm-features.ts';

type Route = { request(): { url(): string }; continue(): Promise<void>; abort(): Promise<void> };

async function openPanel({ operator, north }: Scenario, driver: string) {
  const { chromium } = await import(driver);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    const { origin, panel } = operator;
    page.setDefaultTimeout(8000);
    await page.route('**/*', (route: Route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.context().addCookies([{ name: '__Host-operator', value: panel.token, url: origin.replace('http:', 'https:'),
      secure: true, httpOnly: true, sameSite: 'Strict' }]);
    await page.setExtraHTTPHeaders(panel.signed);
    await page.goto(origin + '/internal/onboarding');
    await page.getByRole('link', { name: 'Firm features' }).press('Enter');
    await page.getByRole('heading', { name: 'Firm features' }).waitFor();
    const selector = page.getByRole('combobox', { name: 'Firm', exact: true });
    await selector.selectOption(north.firm);
    await page.getByRole('heading', { name: 'North Shore Accounting' }).waitFor();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    return { page, button, selector, close: () => browser.close() };
  } catch {
    await browser.close();
    throw new Error('firm features / open assigned firm in operator panel');
  }
}

type Controls = Awaited<ReturnType<typeof openPanel>>;

async function capture({ page }: Controls, name: string) {
  const directory = process.env.FIRM_FEATURE_CAPTURES;
  if (!directory) return;
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.screenshot({ path: directory + '/' + name + '-' + colorScheme + '.jpg', quality: 90, fullPage: true });
  }
}

async function enableInvitations(t: TestContext, controls: Controls) {
  const { page, button } = controls;
  const enable = button('Enable staff invitations');
  await enable.waitFor();
  await t.test('firm features / unreleased status visible', async () =>
    assert.equal(await page.getByText('Unreleased', { exact: true }).count(), 1));
  await t.test('firm features / no unreleased action', async () =>
    assert.equal(await button('Enable membership management').count(), 0));
  await enable.press('Enter');
  await button('Cancel').press('Enter');
  await t.test('firm features / cancel returns keyboard focus', async () =>
    assert.equal(await enable.evaluate((node: HTMLElement) => node === document.activeElement), true));
  await enable.press('Enter');
  const confirm = button('Confirm enabling staff invitations');
  await t.test('firm features / primary submission height', async () =>
    assert.equal(await confirm.evaluate((node: HTMLElement) => node.offsetHeight), 32));
  await t.test('firm features / secondary cancel height', async () =>
    assert.equal(await button('Cancel').evaluate((node: HTMLElement) => node.offsetHeight), 28));
  await t.test('firm features / confirmation requires reason', async () => assert.equal(await confirm.isDisabled(), true));
  await page.getByRole('combobox', { name: 'Reason' }).selectOption('approved_rollout');
  await capture(controls, 'review-1280');
  await confirm.press('Enter');
  await page.getByRole('status').filter({ hasText: 'Feature updated.' }).waitFor();
  await button('Disable staff invitations').waitFor();
  await capture(controls, 'enabled-1280');
}

async function checkDeniedRead(t: TestContext, { page, button, selector }: Controls) {
  const start = Date.now();
  await page.clock.install({ time: new Date(start) });
  await page.clock.pauseAt(new Date(start + 1000));
  await page.reload();
  await selector.waitFor();

  const endpoint = '**/internal/api/features';
  let denied = 0;
  type DeniedRead = { fulfill(options: { status: number }): Promise<void> };
  const deny = (route: DeniedRead) => {
    denied++;
    return route.fulfill({ status: 403 });
  };
  await page.route(endpoint, deny);
  try {
    await page.clock.runFor(30000);
    await page.getByRole('status').filter({ hasText: 'Features unavailable' }).waitFor();
    await t.test('firm features / denial clears the firm list', async () => assert.equal(await selector.count(), 0));
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      Reflect.deleteProperty(document, 'hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.clock.runFor(300000);
    await t.test('firm features / refocus and five minutes idle produce no repeat denial', () => assert.equal(denied, 1));
  } finally {
    await page.unroute(endpoint, deny);
  }

  await button('Refresh features').press('Enter');
  await selector.waitFor();
  const [next] = await Promise.all([page.waitForResponse(endpoint), page.clock.runFor(30000)]);
  await t.test('firm features / successful manual refresh restores polling', () => assert.equal(next.status(), 200));
}

async function featurePage(t: TestContext, scenario: Scenario, driver: string) {
  const controls = await openPanel(scenario, driver);
  const { page, button, selector } = controls;
  const { operator, customer, north, south } = scenario;
  try {
    await enableInvitations(t, controls);
    await t.test('firm features / browser change opens the customer list without restart', async () =>
      assert.equal((await operator.invitations(customer.origin, north)).status, 200));
    await selector.selectOption(south.firm);
    await page.getByRole('heading', { name: 'South Creek Partners' }).waitFor();
    await t.test('firm features / second firm still offers enable', async () =>
      assert.equal(await button('Enable staff invitations').isVisible(), true));
    await selector.selectOption(north.firm);
    await page.setViewportSize({ width: 320, height: 720 });
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await page.emulateMedia({ forcedColors: 'active' });
    await button('Disable staff invitations').press('Enter');
    await t.test('firm features / confirmation reflows at double text size', async () =>
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)));
    await page.getByRole('combobox', { name: 'Reason' }).selectOption('incident_response');
    await button('Confirm disabling staff invitations').press('Enter');
    await button('Enable staff invitations').waitFor();
    await t.test('firm features / browser withdrawal closes the customer list without restart', async () =>
      assert.equal((await operator.invitations(customer.origin, north)).status, 403));
    await checkDeniedRead(t, controls);
  } finally {
    await controls.close();
  }
}

export { featurePage, openPanel };
