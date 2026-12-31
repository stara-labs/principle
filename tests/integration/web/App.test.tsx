import React, { act } from 'react';
import { describe, expect, vi, it } from 'vitest';
import App from '../../../apps/web/src/App';
import { view } from './dom';

async function openPage(path: string, role = 'administrator') {
  const { root, mount } = view();
  window.history.replaceState(null, '', path);
  const request = vi.fn(async (url: string) => {
    if (url === '/api/organization/time') return Response.json({ remainingMs: 600_000, deadline: 'idle' });
    return Response.json({ name: 'North Example', role, firm: 'north', member: 'alex' });
  });
  vi.stubGlobal('fetch', request);
  await act(async () => root.render(<App />));
  return { mount, request };
}

describe.each(['/organization', '/preview/cpa', '/preview/client', '/client', '/unknown'])('retired or unknown %s', path => {
  it('makes no data request', async () => expect((await openPage(path)).request).not.toHaveBeenCalled());
});

it('makes no data requests on sign-in', async () =>
  expect((await openPage('/sign-in')).request).not.toHaveBeenCalled());

it('marks the staging host above the form', async () => {
  const { root, mount } = view();
  vi.stubGlobal('location', new URL('https://staging.principle.tax/sign-in'));
  await act(async () => root.render(<App />));
  expect(mount.firstElementChild?.textContent).toBe('Staging');
});

it('omits the banner outside staging', async () =>
  expect((await openPage('/sign-in')).mount.textContent).not.toContain('Staging'));

it('opens the shared sign-in form', async () =>
  expect((await openPage('/sign-in')).mount.querySelector('input[name=firm]')).toBeTruthy());

it('canonicalizes verified entry', async () => {
  await openPage('/');
  expect(location.pathname).toBe('/firm');
});

it('does not expose an unrecognized role', async () =>
  expect((await openPage('/', 'client')).mount.textContent).not.toContain('North Example'));

it('marks the firm home as current', async () =>
  expect((await openPage('/firm')).mount.querySelector('nav a[aria-current=page]')?.getAttribute('href')).toBe('/firm'));
