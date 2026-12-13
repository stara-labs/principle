import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';

const origin = 'http://127.0.0.1:8080';
const sample = { key: 'sample-return', label: 'Sample return' };

 test('the local stack serves the synthetic sample in Chromium', async (t) => {
  const readiness = await fetch(`${origin}/health/ready`, {
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(readiness.status, 200, 'proxied readiness status');
  assert.deepEqual(await readiness.json(), { status: 'ok' });
  t.diagnostic('GET /health/ready returned HTTP 200 and {"status":"ok"}');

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
});
