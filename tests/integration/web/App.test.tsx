import React, { act } from 'react';
import { describe, expect, vi, it } from 'vitest';
import App from '../../../apps/web/src/App';
import { view, type View } from './dom';

const sampleRecord = { key: 'sample-return', label: '2026 income tax return' };
const missing = () => Response.json({ error: 'not found' }, { status: 404 });
const pending = () => new Promise<Response>(() => {});

async function render({ mount, root }: View, response: () => Promise<Response>, path = '/') {
  window.history.replaceState(null, '', path);
  document.title = 'Returns | Principle';
  const fetchRecord = vi.fn<typeof fetch>().mockReturnValue(response());
  vi.stubGlobal('fetch', fetchRecord);
  await act(async () => root.render(<App />));
  return { mount, title: document.title, fetchRecord, find: (selector: string) => mount.querySelector(selector) };
}

function samplePage(response: () => Promise<Response>, path = '/') {
  const page = () => render(view(), response, path);
  if (path === '/preview/client') {
    it('uses local data', async () => expect((await page()).fetchRecord).not.toHaveBeenCalled());
    return page;
  }
  it('fetches once', async () => expect((await page()).fetchRecord).toHaveBeenCalledTimes(1));
  it('requests the sample by GET', async () => {
    const app = await page();
    expect(app.fetchRecord).toHaveBeenCalledWith('/api/records/sample-return', expect.objectContaining({ method: 'GET' }));
  });
  return page;
}

describe('pending sample', () => {
  const page = samplePage(pending);
  it('announces loading', async () => expect((await page()).find('[role="status"]')?.textContent).toBe('Loading returns…'));
  it('withholds fields', async () => expect((await page()).find('dl')).toBeNull());
});

for (const [code, status, alert] of [[404, 'No returns yet.', ''], [503, '', 'Unable to load returns.']] as const) {
  describe('pending request resolves to HTTP ' + code, () => {
    samplePage(pending);
    for (const [role, initial, final] of [['status', 'Loading returns…', status], ['alert', '', alert]]) {
      async function transition(view: View) {
        const request = Promise.withResolvers<Response>();
        const { find } = await render(view, () => request.promise);
        const selector = `[role="${role}"]`;
        const original = find(selector);
        const before = original?.textContent;
        await act(async () => request.resolve(code === 404 ? missing() : new Response(null, { status: code })));
        return { before, original, current: find(selector) };
      }
      it(role + ' starts with pending copy', async () => expect((await transition(view())).before).toBe(initial));
      it(role + ' retains its live region', async () => {
        const { original, current } = await transition(view());
        expect(current).toBe(original);
      });
      it(role + ' updates in place', async () => expect((await transition(view())).original?.textContent).toBe(final));
    }
  });
}

describe('root sample', () => {
  const page = samplePage(async () => Response.json(sampleRecord));
  it('shows the heading', async () => expect((await page()).find('h1')?.textContent).toBe('Returns'));
  it('preserves the title', async () => { expect((await page()).title).toBe('Returns | Principle'); });
  it('presents the return name', async () => expect((await page()).find('li')?.textContent).toBe(sampleRecord.label));
  it('keeps the storage key out of the UI', async () => expect((await page()).mount.textContent).not.toContain(sampleRecord.key));
  it('shows a document title for the seeded return', async () => {
    const app = await render(view(), async () => Response.json({ ...sampleRecord, label: 'Sample return' }));
    expect(app.find('li')?.textContent).toBe('Tax return');
  });
  it('marks the staging host above the main content', async () => {
    const harness = view();
    vi.stubGlobal('location', new URL('https://staging.principle.tax/'));
    const app = await render(harness, pending);
    expect(app.mount.firstElementChild?.textContent).toBe('Staging');
  });
  it('omits the banner outside staging', async () => expect((await page()).mount.textContent).not.toContain('Staging'));
  it('clears the loading notice', async () => expect((await page()).find('[role="status"]')?.textContent).toBe(''));
});

for (const path of ['/', '/preview/cpa']) {
  describe('missing sample at ' + path, () => {
    const page = samplePage(async () => missing(), path);
    it('gives neutral status', async () => expect((await page()).find('main [role="status"]')?.textContent).toBe('No returns yet.'));
    it('does not alert', async () => expect((await page()).find('[role="alert"]')?.textContent).toBe(''));
  });
}

for (const [name, response] of [
  ['network failure', () => Promise.reject(new TypeError('Network error'))],
  ['unexpected 404 body', async () => Response.json({}, { status: 404 })],
  ['HTML 404', async () => new Response('<html></html>', { status: 404 })],
  ['invalid JSON', async () => new Response('{')],
  ['service unavailable', async () => new Response(null, { status: 503 })],
  ['null', async () => Response.json(null)],
  ['missing label', async () => Response.json({ key: sampleRecord.key })],
  ['non-string label', async () => Response.json({ ...sampleRecord, label: 42 })],
  ['unexpected field', async () => Response.json({ ...sampleRecord, extra: 'not part of the contract' })],
] as const) {
  describe(name, () => {
    const page = samplePage(response);
    it('announces failure', async () => expect((await page()).find('[role="alert"]')?.textContent).toBe('Unable to load returns.'));
    it('clears loading', async () => expect((await page()).find('[role="status"]')?.textContent).toBe(''));
    it('withholds fields', async () => expect((await page()).find('dl')).toBeNull());
  });
}

for (const [kind, heading, content, aside] of [
  ['cpa', 'CPA workspace', sampleRecord.label, 'Record context'],
  ['client', 'Client workspace', 'Waiting for review', 'What happens next'],
]) {
  describe(kind + ' preview', () => {
    const path = '/preview/' + kind;
    const page = samplePage(async () => Response.json(sampleRecord), path);
    it('shows heading', async () => expect((await page()).find('h1')?.textContent).toBe(heading));
    it('sets the document title', async () => { expect((await page()).title).toBe(heading + ' | Principle'); });
    it('shows workspace content', async () => expect((await page()).find('main')?.textContent).toContain(content));
    it('labels the sidebar', async () => expect((await page()).find('aside h2')?.textContent).toBe(aside));
    it('marks current navigation', async () => expect((await page()).find('nav a[aria-current="page"]')?.getAttribute('href')).toBe(path));
    it('keeps the workspace free of environment copy', async () =>
      expect((await page()).mount.textContent).not.toMatch(/synthetic|preview|staging|sample|example/i));
  });
}
