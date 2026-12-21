import React, { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import App from '../../../apps/web/src/App';
import { view } from './dom';

const invite = 'Invite a Firm Member';

async function openOrganization(capabilities: unknown, role = 'administrator') {
  const { root, mount } = view();
  const entry = { name: 'North Example', firm: 'north', member: 'taylor', role, capabilities };
  const invitations = vi.fn(() => Response.json({ firm: entry.firm, offers: [] }));
  vi.stubGlobal('fetch', async (path: string) => {
    switch (path) {
      case '/api/organization/entry': return Response.json(entry);
      case '/api/organization/time': return Response.json({ remainingMs: 600_000, deadline: 'idle' });
      case '/api/organization/logout': return new Response(null, { status: 204 });
      case '/api/admin/invitations': return invitations();
      default: throw new Error('Unexpected organization request');
    }
  });
  window.history.replaceState(null, '', '/organization');
  await act(async () => root.render(<App />));

  const button = (name: string) => Array.from(mount.querySelectorAll('button')).find(item => item.textContent === name);
  async function press(name: string) {
    const action = button(name);
    if (!action) throw new Error('Expected button ' + name);
    await act(async () => action.click());
  }
  return { mount, button, press, invitations };
}

describe.each([
  { reason: 'disabled', capabilities: { inviteMembers: false } },
  { reason: 'missing capability', capabilities: {} },
  { reason: 'missing capabilities object', capabilities: undefined },
  { reason: 'null capabilities object', capabilities: null },
  { reason: 'string instead of boolean', capabilities: { inviteMembers: 'true' } },
])('administrator with invitations unavailable ($reason)', ({ capabilities }) => {
  it('keeps the verified firm home open', async () => {
    const { mount } = await openOrganization(capabilities);
    expect(mount.querySelector('h1')?.textContent).toBe('North Example');
  });

  it('omits the invitation action', async () => {
    const { button } = await openOrganization(capabilities);
    expect(button(invite)).toBeUndefined();
  });

  it('does not request the invitation list', async () => {
    const { invitations } = await openOrganization(capabilities);
    expect(invitations).not.toHaveBeenCalled();
  });

  it('still lets the administrator sign out', async () => {
    const { mount, press } = await openOrganization(capabilities);
    await press('Sign out');
    expect(mount.querySelector('h1')?.textContent).toBe('You signed out');
  });
});

it('opens the invitation list when the administrator selects the enabled action', async () => {
  const { mount, press } = await openOrganization({ inviteMembers: true });
  await press(invite);
  expect(mount.textContent).toContain('No pending invitations.');
});

it('keeps the invitation action unavailable for a non-administrator even with a positive hint', async () => {
  const { button } = await openOrganization({ inviteMembers: true, viewOwnProfile: true }, 'member');
  expect(button(invite)).toBeUndefined();
});
