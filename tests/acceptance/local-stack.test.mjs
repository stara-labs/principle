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

  assert.equal((await waitForHttp(`${appOrigin}/health/ready`)).status, 200);
  const browser = await chromium.launch({ timeout: 15_000 });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(10_000);
    for (const path of ['/', '/preview/cpa']) {
      const [sampleResponse, document] = await Promise.all([
        page.waitForResponse(response => response.url() === `${appOrigin}/api/records/sample-return`),
        page.goto(`${appOrigin}${path}`),
      ]);
      assert.equal(document?.status(), 200);
      assert.equal(sampleResponse.status(), 404);
      assert.deepEqual(await sampleResponse.json(), { error: 'not found' });
      await page.getByRole('main').getByText('No sample record yet.', { exact: true }).waitFor();
      assert.match(await page.getByRole('status').ariaSnapshot(), /No sample record yet\./);
      assert.equal(await page.getByRole('alert').textContent(), '');
    }
  } finally {
    await browser.close();
  }

  await compose('run', '--rm', '--no-deps', '-T', 'packaged', 'node', 'src/migrate.ts', 'seed');
  const sampleResponse = await request(`${appOrigin}/api/records/sample-return`);
  assert.equal(sampleResponse.status, 200, 'packaged synthetic record status');
  assert.match(sampleResponse.headers.get('content-type') ?? '', /^application\/json\b/i, 'synthetic record content type');
  assert.deepEqual(await sampleResponse.json(), sample, 'packaged synthetic record');

  const readiness = await request(`${appOrigin}/health/ready`);
  assert.equal(readiness.status, 200, 'packaged database readiness status');
  assert.deepEqual(await readiness.json(), { status: 'ok' });

  const health = await request(`${appOrigin}/health`);
  assert.equal(health.status, 200, 'packaged API health status');
  assert.deepEqual(await health.json(), { status: 'ok' }, 'packaged API health JSON');

  const document = await request(`${appOrigin}/`);
  assert.equal(document.status, 200, 'packaged web document status');
  assert.match(document.headers.get('content-type') ?? '', /^text\/html\b/i, 'web document content type');
  const html = await document.text();
  const script = html.match(/<script\b[^>]*\bsrc=["']([^"']+)["']/i);
  assert.ok(script, 'web document references a built script');
  const assetUrl = new URL(script[1], document.url);
  assert.equal(assetUrl.origin, appOrigin, 'built script origin');
  assert.match(assetUrl.pathname, /^\/assets\/.+\.js$/, 'built script path');
  const asset = await request(assetUrl);
  assert.equal(asset.status, 200, 'built script status');
  assert.match(asset.headers.get('content-type') ?? '', /^(?:text|application)\/javascript\b/i, 'built script content type');
  assert.ok((await asset.arrayBuffer()).byteLength > 0, 'built script has content');

  const missing = await request(`${appOrigin}/api/records/unknown`, { accept: 'text/html' });
  assert.equal(missing.status, 404, 'unknown API route status');
  assert.match(missing.headers.get('content-type') ?? '', /^application\/json\b/i, 'unknown API route content type');
  assert.deepEqual(await missing.json(), { error: 'not found' }, 'unknown API route JSON');

  // The standalone Nginx target returns 404 for an unmatched client path.
  assert.equal((await request(`${appOrigin}/unmatched-client-route`)).status, 404,
    'unmatched client navigation preserves the original web target status');
  await assertSampleInChromium(appOrigin, t);
  const license = await request(`${appOrigin}/Inter-OFL.txt`);
  assert.equal(license.status, 200, 'the packaged font license is available');
  assert.match(await license.text(), /SIL OPEN FONT LICENSE/i);
  await assertShellsInChromium(appOrigin);
});

test('the local stack serves the synthetic sample in Chromium', { skip: Boolean(appImage) }, async (t) => {
  const readiness = await fetch(`${origin}/health/ready`, {
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(readiness.status, 200, 'proxied readiness status');
  assert.deepEqual(await readiness.json(), { status: 'ok' });
  t.diagnostic('GET /health/ready returned HTTP 200 and {"status":"ok"}');

  await assertSampleInChromium(origin, t);
  await assertShellsInChromium(origin);
});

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
      assert.equal(document?.status(), 200, 'document status');
      assert.equal(document.url(), `${origin}/`, 'document URL');
      assert.equal(response.status(), 200, 'sample fixture status');
      assert.deepEqual(await response.json(), sample, 'sample fixture JSON');

      const main = page.getByRole('main');
      await main.getByRole('heading', { name: 'Sample record', level: 1, exact: true })
        .waitFor({ state: 'visible' });
      assert.equal(await page.title(), 'Sample record', 'root document title');
      const values = main.locator('dl > dd');
      for (const [position, expected] of [sample.key, sample.label].entries()) {
        const field = values.nth(position);
        await field.waitFor({ state: 'visible' });
        assert.equal(await field.textContent(), expected);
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

async function assertStyledShell(page, theme) {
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
  assert.ok(actual.navToken > 0 && actual.contextToken > 0, `${theme}: Principle frame tokens loaded`);
  assert.equal(actual.nav, actual.navToken, `${theme}: rendered navigation width`);
  assert.equal(actual.context, actual.contextToken, `${theme}: rendered context width`);
  assert.ok(actual.nav > 180 && actual.inset >= 12, `${theme}: shell has navigation width and content spacing`);
  assert.equal(actual.scheme, theme);
  assert.notEqual(actual.workspace, actual.panel, `${theme}: workspace and panel use distinct surfaces`);
  assert.ok(actual.fontUsed && actual.fontLoaded, `${theme}: bundled Inter font is in use`);
  return actual.workspace;
}

async function assertShellsInChromium(appOrigin) {
  const browser = await chromium.launch({ timeout: 15_000 });
  try {
    for (const [path, title] of [['/preview/cpa', 'CPA workspace'], ['/preview/client', 'Client workspace']]) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      try {
        page.setDefaultTimeout(10_000);
        const url = appOrigin + path;
        assert.equal((await page.goto(url))?.status(), 200, 'direct preview navigation');
        await assertPreviewTitle(page, title, 'direct load');
        assert.equal((await page.reload())?.status(), 200, 'preview reload');
        await assertPreviewTitle(page, title, 'reload');
        assert.equal(await page.getByRole('heading', { level: 1 }).textContent(), title);
        await page.getByText(/^Synthetic preview/).waitFor();
        const darkSurface = await assertStyledShell(page, 'dark');
        const home = page.getByRole('navigation').getByRole('link', { name: 'Home' });
        assert.equal(await home.getAttribute('aria-current'), 'page');
        assert.equal(await home.getAttribute('href'), path);
        assert.deepEqual(await page.locator('nav, main, aside').evaluateAll((elements) =>
          elements.map((element) => element.tagName)), ['NAV', 'MAIN', 'ASIDE']);
        const [nav, workspace, context] = await Promise.all(
          ['nav', 'main', 'aside'].map((selector) => page.locator(selector).boundingBox()),
        );
        assert.ok(nav && workspace && context && nav.x < workspace.x && workspace.x < context.x);
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Skip to workspace');
        assert.equal(await page.evaluate(() => document.activeElement?.matches(':focus-visible')), true);
        await page.keyboard.press('Enter');
        assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'MAIN');
        const appearance = page.getByRole('group', { name: 'Appearance and context' });
        const contextButton = appearance.getByRole('button', { name: /context/ });
        const themeButton = appearance.getByRole('button', { name: /theme/ });
        await themeButton.click();
        assert.match(await themeButton.getAttribute('aria-label') ?? '', /Switch to dark theme/);
        await page.reload();
        await page.getByRole('button', { name: 'Switch to dark theme' }).waitFor();
        assert.notEqual(await assertStyledShell(page, 'light'), darkSurface, 'theme switches the workspace surface');
        const clusterBefore = await appearance.boundingBox();
        await contextButton.click();
        assert.equal(await contextButton.getAttribute('aria-expanded'), 'false');
        assert.equal(await page.getByRole('complementary').count(), 0);
        assert.equal(await contextButton.evaluate((button) => button === document.activeElement), true);
        assert.deepEqual(await appearance.boundingBox(), clusterBefore);
        await contextButton.click();
        await page.getByRole('complementary').waitFor();
        assert.deepEqual(await appearance.boundingBox(), clusterBefore);
        const navButton = page.getByRole('button', { name: 'Collapse navigation' });
        await navButton.click();
        await page.getByRole('button', { name: 'Expand navigation' }).click();
        const resize = page.getByRole('separator', { name: 'Resize context' });
        await resize.focus();
        const sizeNow = async () => Number(await resize.getAttribute('aria-valuenow'));
        const min = Number(await resize.getAttribute('aria-valuemin'));
        const max = Number(await resize.getAttribute('aria-valuemax'));
        assert.ok(min > 0 && max > min && await sizeNow() > min);
        await page.keyboard.press('Home');
        assert.equal(await sizeNow(), min);
        await page.keyboard.press('ArrowLeft');
        assert.equal(await sizeNow(), min + 8);
        await page.keyboard.press('ArrowRight');
        assert.equal(await sizeNow(), min);
        await page.keyboard.press('End');
        assert.equal(await sizeNow(), max);
        const hit = await resize.boundingBox();
        assert.ok(hit);
        await page.mouse.move(hit.x + hit.width / 2, hit.y + 40);
        await page.mouse.down();
        await page.mouse.move(hit.x + hit.width / 2 + 24, hit.y + 40);
        await page.mouse.up();
        assert.equal(await sizeNow(), max - 24);
        await contextButton.click();
        await contextButton.click();
        assert.equal(await sizeNow(), max - 24, 'context width survives closing and reopening');
        if (path === '/preview/cpa') {
          await page.getByText('Sample return', { exact: true }).waitFor();
        }
        await navButton.focus();
        assert.equal(await navButton.evaluate((button) => button === document.activeElement), true);
        await page.setViewportSize({ width: 640, height: 900 });
        await page.waitForFunction(() => document.activeElement === document.querySelector('nav a[aria-current="page"]'));
        assert.equal(await home.evaluate((link) => link === document.activeElement), true);
        assert.equal(await navButton.count(), 0);
        // Model enlarged root text separately from the narrow viewport.
        await page.addStyleTag({ content: 'html { font-size: 200%; }' });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await page.getByRole('button', { name: 'Show context' }).waitFor();
        assert.equal(await page.getByRole('complementary').count(), 0);
        await page.setViewportSize({ width: 320, height: 700 });
        await contextButton.click();
        await page.getByRole('complementary').waitFor();
        assert.equal(await page.getByRole('main').count(), 0);
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Shift+Tab');
        assert.equal(await page.evaluate(() => document.activeElement?.closest('nav') == null), true,
          'reverse tabbing never focuses navigation behind the narrow context panel');
        assert.equal(await page.locator('nav').evaluate((nav) => nav.inert), true);
        await contextButton.focus();
        await page.keyboard.press('Escape');
        assert.equal(await page.getByRole('complementary').count(), 0);
        assert.equal(await contextButton.evaluate((button) => button === document.activeElement), true);
        assert.equal(await page.getByRole('main').count(), 1);
        assert.equal(await page.locator('nav').evaluate((nav) => nav.inert), false);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
}

async function assertPreviewTitle(page, heading, navigation) {
  const expected = `${heading} | Principle synthetic preview`;
  await page.waitForFunction((title) => document.title === title, expected);
  assert.equal(await page.title(), expected, `preview document title after ${navigation}`);
}
