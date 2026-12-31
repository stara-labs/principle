import React, { act } from 'react';
import { expect, it, vi } from 'vitest';
import App from '../../../apps/web/src/App';
import { view } from './dom';

const entry = {
  name: 'North Example', role: 'member', capabilities: { viewOwnProfile: true },
  firm: '11111111-1111-4111-8111-111111111111', member: '22222222-2222-4222-8222-222222222222',
};
const profile = { name: entry.name, role: entry.role, displayName: 'Example Member', email: 'staff@example.test' };

async function landing(
  scope: object | null = entry,
  read = async () => Response.json(profile),
) {
  const { root, mount } = view();
  window.history.replaceState(null, '', '/organization');
  const requests = vi.fn(async (url: string, options: RequestInit) => {
    if (options.method === 'POST') {
      if (url === '/api/organization/entry' && scope) return Response.json(scope);
      if (url === '/api/organization/time') return Response.json({ remainingMs: 1_200_000, deadline: 'idle' });
      if (url === '/api/organization/profile') return read();
      if (url === '/api/organization/logout') return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 403 });
  });
  vi.stubGlobal('fetch', requests);
  await act(async () => root.render(<App />));
  const button = (name: string) => [...mount.querySelectorAll('button')].find(item => item.textContent === name);
  return { mount, button, requests };
}

it('offers an active Firm Member their own profile', async () =>
  expect((await landing()).button('View your profile')).toBeDefined());

it('does not present invitation management to staff', async () =>
  expect((await landing()).button('Invite a Firm Member')).toBeUndefined());

it('makes no administrator request on member entry', async () => {
  const { requests } = await landing();
  expect(requests.mock.calls.some(([path]) => path.startsWith('/api/admin/'))).toBe(false);
});

it('waits for the member to request their profile', async () => {
  const { requests } = await landing();
  expect(requests.mock.calls.some(([path]) => path === '/api/organization/profile')).toBe(false);
});

for (const [reason, scope] of [
  ['no authorization', null],
  ['unknown role', { ...entry, role: 'unknown' }],
  ['no member opt-in', { ...entry, capabilities: { viewOwnProfile: false } }],
  ['malformed capability', { ...entry, capabilities: { viewOwnProfile: 'yes' } }],
  ['obsolete profile marker', { ...entry, capabilities: undefined, profile: true }],
] as const) {
  it('withholds the firm on ' + reason, async () =>
    expect((await landing(scope)).mount.textContent?.includes(entry.name)).toBe(false));
}

async function openProfile(read?: () => Promise<Response>) {
  const page = await landing(entry, read);
  const control = page.button('View your profile');
  if (!control) throw new Error('Member landing requires a profile action');
  await act(async () => control.click());
  return page;
}

it('closes the profile on Home', async () => {
  const { mount } = await openProfile();
  const home = mount.querySelector<HTMLAnchorElement>('nav a');
  if (!home) throw new Error('Missing Home link');
  await act(async () => home.click());
  expect(mount.textContent).not.toContain(profile.email);
});

it('binds the profile request to the expected membership', async () => {
  const { requests } = await openProfile();
  const request = requests.mock.calls.find(([url]) => url === '/api/organization/profile');
  expect(new Headers(request?.[1].headers).get('x-principle-member') === entry.member).toBe(true);
});

it('shows the verified email only on the requested profile', async () => {
  const { mount } = await openProfile();
  expect(mount.textContent?.includes(profile.email)).toBe(true);
});

for (const [reason, read] of [
  ['denied request', async () => Response.json(profile, { status: 403 })],
  ['different firm', async () => Response.json({ ...profile, name: 'Other firm' })],
  ['changed role', async () => Response.json({ ...profile, role: 'administrator' })],
  ['missing display name', async () => Response.json({ ...profile, displayName: null })],
] as const) {
  it('withholds the profile on ' + reason, async () => {
    const { mount } = await openProfile(read);
    expect(mount.textContent?.includes(profile.email)).toBe(false);
  });
}

it('ignores a delayed profile after sign-out', async () => {
  const reply = Promise.withResolvers<Response>();
  const { button, mount } = await openProfile(() => reply.promise);
  const logout = button('Sign out');
  if (!logout) throw new Error('Sign out required while waiting for profile');
  await act(async () => logout.click());
  await act(async () => reply.resolve(Response.json(profile)));
  expect(mount.textContent?.includes(profile.email)).toBe(false);
});

it('moves focus to the profile heading after verification', async () => {
  const { mount } = await openProfile();
  expect(document.activeElement === mount.querySelector('h2')).toBe(true);
});

async function closeProfile() {
  const page = await openProfile();
  const back = page.button('Back to organization');
  if (!back) throw new Error('Profile requires a return action');
  await act(async () => back.click());
  return page;
}

it('restores focus to the profile action on return', async () => {
  const { button } = await closeProfile();
  expect(document.activeElement === button('View your profile')).toBe(true);
});

it('removes the verified address from the page on return', async () => {
  const { mount } = await closeProfile();
  expect(mount.textContent?.includes(profile.email)).toBe(false);
});
