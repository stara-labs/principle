import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

const exec = promisify(execFile);
const origin = 'http://127.0.0.1:8080';
const sample = { key: 'sample-return', label: 'Sample return' };
const appImage = process.env.PRI20_APP_IMAGE;
const packagedPort = '4317';

async function docker(...args) {
  const { stdout } = await exec('docker', args, { timeout: 150_000 });
  return stdout.trim();
}

function request(url, headers) {
  return fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(5_000) });
}

async function waitForHttp(url) {
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      return await request(url);
    } catch (error) {
      if (Date.now() >= deadline) throw new Error(`Packaged listener did not answer at ${url}`, { cause: error });
      await delay(250);
    }
  }
}

test('the packaged image serves the web and synthetic API on one port', { skip: !appImage }, async (t) => {
  const { appOrigin, compose } = await startUnseededApp(t);
  await assertEmptyState(t, appOrigin);

  // The seed must run against the same database, after proving the empty state.
  await compose('run', '--rm', '--no-deps', '-T', 'packaged', 'node', 'src/migrate.ts', 'seed');
  await assertPackagedApi(t, appOrigin);
  await assertWebAssets(t, appOrigin);
  await assertMissingRoutes(t, appOrigin);
  await assertSampleInChromium(appOrigin, t);
  const license = await request(`${appOrigin}/Inter-OFL.txt`);
  await t.test('the packaged font license is available', () => assert.equal(license.status, 200));
  await t.test('license text', async () => assert.match(await license.text(), /SIL OPEN FONT LICENSE/i));
  await assertShellsInChromium(t, appOrigin);
});

test('the local stack serves the synthetic sample in Chromium', { skip: Boolean(appImage) }, async (t) => {
  const readiness = await fetch(`${origin}/health/ready`, {
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
  });
  await t.test('proxied readiness status', () => assert.equal(readiness.status, 200));
  await t.test('proxied readiness JSON', async () => assert.deepEqual(await readiness.json(), { status: 'ok' }));
  t.diagnostic('GET /health/ready returned HTTP 200 and {"status":"ok"}');

  await assertSampleInChromium(origin, t);
  await assertShellsInChromium(t, origin);
});

async function startUnseededApp(t) {
  const imageId = await docker('image', 'inspect', '--format', '{{.Id}}', '--', appImage);
  assert.match(imageId, /^sha256:[0-9a-f]{64}$/, 'locally built image ID');

  const project = `pri20-${randomUUID()}`;
  const compose = (...args) => docker(
    'compose', '--project-name', project, '--file', 'compose.yaml', '--profile', 'packaged-smoke', ...args,
  );
  t.after(async () => {
    await compose('down', '--volumes', '--remove-orphans');
    const label = `label=com.docker.compose.project=${project}`;
    for (const resource of ['container', 'network', 'volume']) {
      assert.equal(await docker(resource, 'ls', ...(resource === 'container' ? ['--all'] : []), '--quiet', '--filter', label), '',
        `no remaining packaged-smoke ${resource}s`);
    }
  });

  await compose('up', '--wait', '--wait-timeout', '120', 'db');
  await compose('run', '--rm', '--no-deps', '-T', 'packaged', 'node', 'src/migrate.ts', 'migrate');
  await compose('up', '--detach', '--no-deps', '--no-build', 'packaged');

  const container = await compose('ps', '--quiet', 'packaged');
  assert.match(container, /^[0-9a-f]{64}$/, 'one running packaged container');
  const runningImageId = await docker('container', 'inspect', '--format', '{{.Image}}', container);
  assert.equal(runningImageId, imageId, 'running container image ID');
  t.diagnostic(`Running packaged image ${runningImageId} after migration`);

  const address = await compose('port', 'packaged', packagedPort);
  assert.match(address, /^127\.0\.0\.1:\d+$/, 'loopback HTTP binding');
  const appOrigin = `http://${address}`;

  assert.equal((await waitForHttp(`${appOrigin}/health/ready`)).status, 200, 'packaged app ready before seeding');
  return { appOrigin, compose };
}

async function assertEmptyState(t, appOrigin) {
  const browser = await chromium.launch({ timeout: 15_000 });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(10_000);
    for (const path of ['/', '/preview/cpa']) {
      const [sampleResponse, document] = await Promise.all([
        page.waitForResponse(response => response.url() === `${appOrigin}/api/records/sample-return`),
        page.goto(`${appOrigin}${path}`),
      ]);
      await t.test(path + ' empty document', () => assert.equal(document?.status(), 200));
      await t.test(path + ' empty status', () => assert.equal(sampleResponse.status(), 404));
      await t.test(path + ' empty JSON', async () => assert.deepEqual(await sampleResponse.json(), { error: 'not found' }));
      await page.getByRole('main').getByText('No sample record yet.', { exact: true }).waitFor();
      await t.test(path + ' empty announcement', async () => assert.match(await page.getByRole('status').ariaSnapshot(), /No sample record yet\./));
      await t.test(path + ' empty alert', async () => assert.equal(await page.getByRole('alert').textContent(), ''));
    }
  } finally {
    await browser.close();
  }
}

async function assertPackagedApi(t, appOrigin) {
  const sampleResponse = await request(`${appOrigin}/api/records/sample-return`);
  await t.test('packaged synthetic record status', () => assert.equal(sampleResponse.status, 200));
  await t.test('synthetic record content type', () => assert.match(sampleResponse.headers.get('content-type') ?? '', /^application\/json\b/i));
  await t.test('packaged synthetic record', async () => assert.deepEqual(await sampleResponse.json(), sample));

  const readiness = await request(`${appOrigin}/health/ready`);
  await t.test('packaged database readiness status', () => assert.equal(readiness.status, 200));
  await t.test('readiness JSON', async () => assert.deepEqual(await readiness.json(), { status: 'ok' }));

  const health = await request(`${appOrigin}/health`);
  await t.test('packaged API health status', () => assert.equal(health.status, 200));
  await t.test('packaged API health JSON', async () => assert.deepEqual(await health.json(), { status: 'ok' }));
}

async function assertWebAssets(t, appOrigin) {
  const document = await request(`${appOrigin}/`);
  await t.test('packaged web document status', () => assert.equal(document.status, 200));
  await t.test('web document content type', () => assert.match(document.headers.get('content-type') ?? '', /^text\/html\b/i));
  const html = await document.text();
  const script = html.match(/<script\b[^>]*\bsrc=["']([^"']+)["']/i);
  assert.ok(script, 'web document references a built script');
  const assetUrl = new URL(script[1], document.url);
  assert.equal(assetUrl.origin, appOrigin, 'built script origin');
  assert.match(assetUrl.pathname, /^\/assets\/.+\.js$/, 'built script path');
  const asset = await request(assetUrl);
  await t.test('built script status', () => assert.equal(asset.status, 200));
  await t.test('built script content type', () => assert.match(asset.headers.get('content-type') ?? '', /^(?:text|application)\/javascript\b/i));
  await t.test('built script has content', async () => assert.ok((await asset.arrayBuffer()).byteLength > 0));
}

async function assertMissingRoutes(t, appOrigin) {
  const missing = await request(`${appOrigin}/api/records/unknown`, { accept: 'text/html' });
  await t.test('unknown API route status', () => assert.equal(missing.status, 404));
  await t.test('unknown API route content type', () => assert.match(missing.headers.get('content-type') ?? '', /^application\/json\b/i));
  await t.test('unknown API route JSON', async () => assert.deepEqual(await missing.json(), { error: 'not found' }));

  // The standalone Nginx target returns 404 for an unmatched client path.
  await t.test('unmatched client navigation preserves the original web target status', async () => assert.equal((await request(`${appOrigin}/unmatched-client-route`)).status, 404));
}

async function assertSampleInChromium(origin, t) {
  const browser = await chromium.launch({ timeout: 15_000 });
  let timer;
  try {
    const browserCheck = async () => {
      const page = await browser.newPage();
      page.setDefaultTimeout(10_000);
      const sampleUrl = `${origin}/api/records/sample-return`;
      const [response, document] = await Promise.all([
        page.waitForResponse((candidate) => (
          candidate.url() === sampleUrl && candidate.request().method() === 'GET'
        )),
        page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' }),
      ]);
      assert.ok(document, 'sample navigation returned a document response');
      await t.test('document status', () => assert.equal(document.status(), 200));
      await t.test('document URL', () => assert.equal(document.url(), `${origin}/`));
      await t.test('sample fixture status', () => assert.equal(response.status(), 200));
      await t.test('sample fixture JSON', async () => assert.deepEqual(await response.json(), sample));

      const main = page.getByRole('main');
      await main.getByRole('heading', { name: 'Sample record', level: 1, exact: true })
        .waitFor({ state: 'visible' });
      await t.test('root document title', async () => assert.equal(await page.title(), 'Sample record'));
      const values = main.locator('dl > dd');
      for (const [position, expected] of [sample.key, sample.label].entries()) {
        const field = values.nth(position);
        await field.waitFor({ state: 'visible' });
        await t.test('sample field ' + position, async () => assert.equal(await field.textContent(), expected));
      }

      t.diagnostic(`Chromium ${browser.version()} loaded ${document.url()} with HTTP ${document.status()}`);
      t.diagnostic(`GET ${response.url()} returned HTTP ${response.status()} and ${JSON.stringify(sample)}`);
      t.diagnostic(`Visible text: Sample record, ${sample.key}, ${sample.label}`);
    };
    await Promise.race([
      browserCheck(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Chromium smoke exceeded 30 seconds')), 30_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    await browser.close();
  }
}

async function assertStyledShell(t, page, theme) {
  await page.getByText('Synthetic preview', { exact: true }).waitFor();
  const actual = await page.locator(`[data-theme="${theme}"]`).evaluate(async (shell) => {
    const style = getComputedStyle(shell);
    const nav = shell.querySelector('nav');
    const context = shell.querySelector('aside');
    // The font, CSS variables, and theme must come from the standard build.
    const faces = await document.fonts.load('400 16px "Inter Variable"');
    return {
      nav: Math.round(nav.getBoundingClientRect().width),
      context: Math.round(context.getBoundingClientRect().width),
      navToken: parseFloat(style.getPropertyValue('--principle-frame-nav-expanded')),
      contextToken: parseFloat(style.getPropertyValue('--principle-frame-context')),
      scheme: style.colorScheme,
      workspace: getComputedStyle(shell.querySelector('main')).backgroundColor,
      panel: getComputedStyle(nav).backgroundColor,
      inset: parseFloat(getComputedStyle(shell.querySelector('[aria-label="Workspace content"]')).paddingLeft),
      fontUsed: getComputedStyle(shell.querySelector('main')).fontFamily.includes('Inter'),
      fontLoaded: faces.some((face) => face.family.replaceAll('"', '') === 'Inter Variable' && face.status === 'loaded'),
    };
  });
  await t.test(`${theme}: navigation token`, () => assert.ok(actual.navToken > 0));
  await t.test(`${theme}: context token`, () => assert.ok(actual.contextToken > 0));
  await t.test(`${theme}: rendered navigation width`, () => assert.equal(actual.nav, actual.navToken));
  await t.test(`${theme}: rendered context width`, () => assert.equal(actual.context, actual.contextToken));
  await t.test(`${theme}: navigation width`, () => assert.ok(actual.nav > 180));
  await t.test(`${theme}: content spacing`, () => assert.ok(actual.inset >= 12));
  await t.test('theme ' + theme, () => assert.equal(actual.scheme, theme));
  await t.test(`${theme}: workspace and panel use distinct surfaces`, () => assert.notEqual(actual.workspace, actual.panel));
  await t.test(`${theme}: bundled Inter font is in use`, () => assert.ok(actual.fontUsed));
  await t.test(`${theme}: Inter font loaded`, () => assert.ok(actual.fontLoaded));
  return actual.workspace;
}

async function assertShellsInChromium(t, appOrigin) {
  const browser = await chromium.launch({ timeout: 15_000 });
  try {
    for (const [path, title] of [['/preview/cpa', 'CPA workspace'], ['/preview/client', 'Client workspace']]) {
      await t.test(title, async t => {
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        t.after(() => page.close());
        page.setDefaultTimeout(10_000);
        const url = appOrigin + path;
        assert.equal((await page.goto(url))?.status(), 200, 'direct preview navigation');
        await assertPreviewTitle(t, page, title, 'direct load');
        assert.equal((await page.reload())?.status(), 200, 'preview reload');
        await assertPreviewTitle(t, page, title, 'reload');
        await t.test('heading', async () => assert.equal(await page.getByRole('heading', { level: 1 }).textContent(), title));
        await page.getByText(/^Synthetic preview/).waitFor();
        const darkSurface = await assertStyledShell(t, page, 'dark');
        const home = page.getByRole('navigation').getByRole('link', { name: 'Home' });
        const appearance = page.getByRole('group', { name: 'Appearance and context' });
        const contextButton = appearance.getByRole('button', { name: /context/ });
        const navButton = page.getByRole('button', { name: 'Collapse navigation' });

        await assertDesktopNavigation(t, page, home, path);
        await assertThemeAndContext(t, page, appearance, contextButton, darkSurface);
        await assertContextResize(t, page, navButton, contextButton);
        if (path === '/preview/cpa') {
          await page.getByText('Sample return', { exact: true }).waitFor();
        }
        await assertNarrowLayout(t, page, navButton, home, contextButton);
      });
    }
  } finally {
    await browser.close();
  }
}

async function assertPreviewTitle(t, page, heading, navigation) {
  const expected = `${heading} | Principle synthetic preview`;
  await page.waitForFunction((title) => document.title === title, expected);
  await t.test(`preview document title after ${navigation}`, async () => assert.equal(await page.title(), expected));
}

async function assertDesktopNavigation(t, page, home, path) {
  await t.test('current page', async () => assert.equal(await home.getAttribute('aria-current'), 'page'));
  await t.test('home link', async () => assert.equal(await home.getAttribute('href'), path));
  await t.test('landmark order', async () => assert.deepEqual(await page.locator('nav, main, aside').evaluateAll((elements) =>
    elements.map((element) => element.tagName)), ['NAV', 'MAIN', 'ASIDE']));
  const [nav, workspace, context] = await Promise.all(
    ['nav', 'main', 'aside'].map((selector) => page.locator(selector).boundingBox()),
  );
  await t.test('column positions', () => assert.ok(nav && workspace && context && nav.x < workspace.x && workspace.x < context.x));
  await page.keyboard.press('Tab');
  await t.test('skip link', async () => assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Skip to workspace'));
  await t.test('visible focus', async () => assert.equal(await page.evaluate(() => document.activeElement?.matches(':focus-visible')), true));
  await page.keyboard.press('Enter');
  await t.test('skip destination', async () => assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'MAIN'));
}

async function assertThemeAndContext(t, page, appearance, contextButton, darkSurface) {
  const themeButton = appearance.getByRole('button', { name: /theme/ });
  await themeButton.click();
  await t.test('theme switch label', async () => assert.match(await themeButton.getAttribute('aria-label') ?? '', /Switch to dark theme/));
  await page.reload();
  await page.getByRole('button', { name: 'Switch to dark theme' }).waitFor();
  const lightSurface = await assertStyledShell(t, page, 'light');
  await t.test('theme switches the workspace surface', () => assert.notEqual(lightSurface, darkSurface));
  const clusterBefore = await appearance.boundingBox();
  await contextButton.click();
  await t.test('collapsed state', async () => assert.equal(await contextButton.getAttribute('aria-expanded'), 'false'));
  await t.test('hidden context', async () => assert.equal(await page.getByRole('complementary').count(), 0));
  await t.test('collapse focus', async () => assert.equal(await contextButton.evaluate((button) => button === document.activeElement), true));
  await t.test('collapsed controls position', async () => assert.deepEqual(await appearance.boundingBox(), clusterBefore));
  await contextButton.click();
  await page.getByRole('complementary').waitFor();
  await t.test('reopened controls position', async () => assert.deepEqual(await appearance.boundingBox(), clusterBefore));
}

async function assertContextResize(t, page, navButton, contextButton) {
  await navButton.click();
  await page.getByRole('button', { name: 'Expand navigation' }).click();
  const resize = page.getByRole('separator', { name: 'Resize context' });
  await resize.focus();
  const sizeNow = async () => Number(await resize.getAttribute('aria-valuenow'));
  const min = Number(await resize.getAttribute('aria-valuemin'));
  const max = Number(await resize.getAttribute('aria-valuemax'));
  await t.test('positive minimum width', () => assert.ok(min > 0));
  await t.test('ordered limits', () => assert.ok(max > min));
  await t.test('initial width exceeds minimum', async () => assert.ok(await sizeNow() > min));
  await page.keyboard.press('Home');
  await t.test('minimum', async () => assert.equal(await sizeNow(), min));
  await page.keyboard.press('ArrowLeft');
  await t.test('keyboard increment', async () => assert.equal(await sizeNow(), min + 8));
  await page.keyboard.press('ArrowRight');
  await t.test('keyboard decrement', async () => assert.equal(await sizeNow(), min));
  await page.keyboard.press('End');
  await t.test('maximum', async () => assert.equal(await sizeNow(), max));
  const hit = await resize.boundingBox();
  assert.ok(hit, 'resize handle has a visible drag target');
  await page.mouse.move(hit.x + hit.width / 2, hit.y + 40);
  await page.mouse.down();
  await page.mouse.move(hit.x + hit.width / 2 + 24, hit.y + 40);
  await page.mouse.up();
  await t.test('dragged size', async () => assert.equal(await sizeNow(), max - 24));
  await contextButton.click();
  await contextButton.click();
  await t.test('context width survives closing and reopening', async () => assert.equal(await sizeNow(), max - 24));
}

async function assertNarrowLayout(t, page, navButton, home, contextButton) {
  await navButton.focus();
  await t.test('navigation focus', async () => assert.equal(await navButton.evaluate((button) => button === document.activeElement), true));
  await page.setViewportSize({ width: 640, height: 900 });
  await page.waitForFunction(() => document.activeElement === document.querySelector('nav a[aria-current="page"]'));
  await t.test('home focus', async () => assert.equal(await home.evaluate((link) => link === document.activeElement), true));
  await t.test('navigation toggle hidden', async () => assert.equal(await navButton.count(), 0));
  // Model enlarged root text separately from the narrow viewport.
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  await t.test('narrow layout', async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true));
  await page.getByRole('button', { name: 'Show context' }).waitFor();
  await t.test('drawer initially hidden', async () => assert.equal(await page.getByRole('complementary').count(), 0));
  await page.setViewportSize({ width: 320, height: 700 });
  await contextButton.click();
  await page.getByRole('complementary').waitFor();
  await t.test('workspace hidden', async () => assert.equal(await page.getByRole('main').count(), 0));
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await t.test('focus leaves navigation', async () => assert.equal(await page.evaluate(() => document.activeElement?.closest('nav') == null), true,
    'reverse tabbing never focuses navigation behind the narrow context panel'));
  await t.test('inert navigation', async () => assert.equal(await page.locator('nav').evaluate((nav) => nav.inert), true));
  await contextButton.focus();
  await page.keyboard.press('Escape');
  await t.test('drawer closed', async () => assert.equal(await page.getByRole('complementary').count(), 0));
  await t.test('focus restored', async () => assert.equal(await contextButton.evaluate((button) => button === document.activeElement), true));
  await t.test('workspace restored', async () => assert.equal(await page.getByRole('main').count(), 1));
  await t.test('navigation restored', async () => assert.equal(await page.locator('nav').evaluate((nav) => nav.inert), false));
  await t.test('restored width', async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true));
}
