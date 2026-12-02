import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

export async function assertExampleVisible(baseUrl) {
  const executablePath = process.env.CHROME_BIN ?? (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : '/usr/bin/google-chrome');
  const browser = await chromium.launch({ executablePath, timeout: 10000 });
  try {
    const page = await browser.newPage();
    await page.goto(baseUrl, { timeout: 10000 });
    await page.getByRole('heading', { name: 'Principle' }).waitFor({ timeout: 5000 });
    const example = page.getByRole('list', { name: 'Examples' }).getByRole('listitem');
    await example.waitFor({ timeout: 5000 });
    assert.deepEqual(await example.allTextContents(), ['Synthetic example']);
  } finally {
    await browser.close();
  }
}
