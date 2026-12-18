import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from '../../../apps/web/src/App';

const sampleRecord = {
  key: 'sample-return',
  label: 'Synthetic sample return',
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
  document.title = '';
});

async function renderWithResponse(response: Promise<Response>) {
  const fetchRecord = vi.fn<typeof fetch>().mockReturnValue(response);
  vi.stubGlobal('fetch', fetchRecord);

  await act(async () => {
    root.render(<App />);
  });

  expect(fetchRecord).toHaveBeenCalledTimes(1);
  expect(fetchRecord).toHaveBeenCalledWith(
    '/api/records/sample-return',
    expect.objectContaining({ method: 'GET' }),
  );
}

it('shows a loading status while the request is pending', async () => {
  const pendingResponse = new Promise<Response>(() => {});
  await renderWithResponse(pendingResponse);

  expect(container.querySelector('[role="status"]')?.textContent).toBe(
    'Loading sample record…',
  );
  expect(container.querySelector('dl')).toBeNull();
});

it.each([
  [404, 'No sample record yet.', ''],
  [503, '', 'Unable to load the sample record.'],
] as const)('updates the mounted live regions after HTTP %s', async (code, statusText, alertText) => {
  const pending = Promise.withResolvers<Response>();
  await renderWithResponse(pending.promise);
  const status = container.querySelector('[role="status"]');
  const alert = container.querySelector('[role="alert"]');
  expect(status?.textContent).toBe('Loading sample record…');
  expect(alert?.textContent).toBe('');

  await act(async () => {
    pending.resolve(code === 404
      ? Response.json({ error: 'not found' }, { status: code })
      : new Response(null, { status: code }));
  });

  expect(container.querySelector('[role="status"]')).toBe(status);
  expect(container.querySelector('[role="alert"]')).toBe(alert);
  expect(status?.textContent).toBe(statusText);
  expect(alert?.textContent).toBe(alertText);
});

it('shows the two labeled fields without changing the root title', async () => {
  document.title = 'Sample record';
  await renderWithResponse(Promise.resolve(Response.json(sampleRecord)));

  expect(container.querySelector('h1')?.textContent).toBe('Sample record');
  expect(document.title).toBe('Sample record');
  const fields = [...container.querySelectorAll('dl > dt, dl > dd')].map(
    (element) => [element.tagName, element.textContent],
  );
  expect(fields).toEqual([
    ['DT', 'Key'],
    ['DD', sampleRecord.key],
    ['DT', 'Label'],
    ['DD', sampleRecord.label],
  ]);
  expect(container.querySelector('[role="status"]')?.textContent).toBe('');
});

it.each(['/', '/preview/cpa'])('shows a neutral missing sample status at %s', async (path) => {
  window.history.replaceState(null, '', path);
  await renderWithResponse(Promise.resolve(Response.json({ error: 'not found' }, { status: 404 })));
  expect(container.querySelector('main [role="status"]')?.textContent).toBe('No sample record yet.');
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('');
});

it.each([
  ['network failure', () => Promise.reject(new TypeError('Network error'))],
  ['unexpected 404 body', () => Promise.resolve(Response.json({}, { status: 404 }))],
  ['HTML 404', () => Promise.resolve(new Response('<html></html>', { status: 404 }))],
  ['invalid JSON', () => Promise.resolve(new Response('{'))],
])('shows a load failure for %s', async (_, response) => {
  await renderWithResponse(response());
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Unable to load the sample record.');
});

it('announces a failed request as an alert', async () => {
  await renderWithResponse(Promise.resolve(new Response(null, { status: 503 })));

  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    'Unable to load the sample record.',
  );
  expect(container.querySelector('[role="status"]')?.textContent).toBe('');
  expect(container.querySelector('dl')).toBeNull();
});

it.each([
  ['null', null],
  ['missing label', { key: sampleRecord.key }],
  ['non-string label', { ...sampleRecord, label: 42 }],
  ['unexpected field', { ...sampleRecord, extra: 'not part of the contract' }],
])('shows the existing error for a successful response with %s', async (_description, payload) => {
  await renderWithResponse(Promise.resolve(Response.json(payload)));

  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    'Unable to load the sample record.',
  );
  expect(container.querySelector('[role="status"]')?.textContent).toBe('');
  expect(container.querySelector('dl')).toBeNull();
});

it('renders the CPA preview around the existing sample API', async () => {
  window.history.replaceState(null, '', '/preview/cpa');
  await renderWithResponse(Promise.resolve(Response.json(sampleRecord)));
  expect(container.querySelector('h1')?.textContent).toBe('CPA workspace');
  expect(document.title).toBe('CPA workspace | Principle synthetic preview');
  expect(container.querySelector('main')?.textContent).toContain(sampleRecord.label);
  expect(container.querySelector('aside h2')?.textContent).toBe('Record context');
  expect(container.querySelector('nav a[aria-current="page"]')?.getAttribute('href')).toBe('/preview/cpa');
  expect(container.textContent).toContain('Synthetic preview');
});

it('labels the client fixture and does not fetch data for it', async () => {
  window.history.replaceState(null, '', '/preview/client');
  const fetchRecord = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchRecord);
  await act(async () => { root.render(<App />); });
  expect(container.querySelector('h1')?.textContent).toBe('Client workspace');
  expect(document.title).toBe('Client workspace | Principle synthetic preview');
  expect(container.querySelector('main')?.textContent).toContain('Waiting for review');
  expect(container.querySelector('aside h2')?.textContent).toBe('What happens next');
  expect(container.querySelector('nav a[aria-current="page"]')?.getAttribute('href')).toBe('/preview/client');
  expect(container.textContent).toContain('Synthetic preview');
  expect(fetchRecord).not.toHaveBeenCalled();
});
