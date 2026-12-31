import React, { act } from 'react';
import { vi } from 'vitest';
import App from '../../../../apps/web/src/App';
import { view } from '../../web/dom';

const signedIn = { name: 'Synthetic firm', role: 'administrator', member: 'self', firm: 'office',
  capabilities: { viewOwnProfile: true, inviteMembers: true, manageMembers: true } };
const staff = { name: 'Synthetic staff', email: 'staff@example.invalid', id: 'staff', status: 'active', role: 'member', version: 'first' };
const self = { ...staff, id: 'self', name: 'Administrator', email: 'admin@example.invalid', role: 'administrator' };
const directory = { tenant: 'office', members: [self, staff] };
const unavailable = (status: number) => new Response(null, { status });
const accessEnded = 'You no longer have access to this firm. Contact your firm administrator if you think this is a mistake.';

// Keep raw command values, rendered staff details and DOM nodes out of diffs.
function submitted(actions: RequestInit[]): Record<string, unknown> {
  if (actions.length !== 1) throw new Error('Expected exactly one membership command');
  try {
    const body = JSON.parse(String(actions[0].body));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* JSON parse failures may quote the submitted data. */ }
  throw new Error('Expected a structured membership command');
}

type Replies = {
  entry?: Response;
  list?: Response | Promise<Response>;
  refresh?: Response;
  result?: Response | Promise<Response>;
  clock?: Response;
  continuation?: Response;
  invitations?: Response;
  provider?: Response;
  verify?: Promise<Response>;
};

function verificationReply(path: string, settings: Replies) {
  switch (path) {
    case '/api/initial/provider': return Response.json({ key: 'synthetic' });
    case 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=synthetic':
      return settings.provider ?? Response.json({ mfaPendingCredential: 'pending', mfaInfo: [{ totpInfo: {}, mfaEnrollmentId: 'fixture' }] });
    case 'https://identitytoolkit.googleapis.com/v2/accounts/mfaSignIn:finalize?key=synthetic':
      return settings.verify ?? Response.json({ idToken: 'fixture' });
    default: throw new Error('Unexpected request');
  }
}

function organizationReply(path: string, settings: Replies) {
  switch (path) {
    case '/api/organization/logout': return unavailable(204);
    case '/api/organization/entry': return settings.entry ?? Response.json(signedIn);
    case '/api/organization/time': return settings.clock ?? Response.json({ remainingMs: 600000, deadline: 'idle' });
    case '/api/organization/continue': return settings.continuation ?? unavailable(503);
    case '/api/admin/invitations': return settings.invitations ?? unavailable(503);
    default: return verificationReply(path, settings);
  }
}

// The shared view registers per-test unmount, history and fetch cleanup
// before rendering. Never reuse a consumed response across scenarios.
async function open(settings: Replies = {}) {
  const { mount, root } = view();
  window.history.replaceState(null, '', '/organization');
  const actions: RequestInit[] = [];
  const readsByMember: string[] = [];
  vi.stubGlobal('fetch', async (path: string, options: RequestInit) => {
    switch (path) {
      case '/api/admin/members':
        readsByMember.push(new Headers(options.headers).get('x-principle-member') ?? '');
        return (readsByMember.length === 1 ? settings.list : settings.refresh) ?? Response.json(directory);
      case '/api/admin/members/change':
        actions.push(options);
        return settings.result ?? Response.json({ outcome: 'changed' });
      default: return organizationReply(path, settings);
    }
  });
  await act(async () => root.render(<App />));
  function find(text: string) {
    return [...mount.querySelectorAll('button')].find(item => item.textContent === text);
  }
  async function click(text: string) {
    const button = find(text);
    if (!button) throw new Error('Missing action: ' + text);
    await act(async () => button.click());
  }
  return { mount, find, click, actions, readsByMember };
}

async function panel(settings?: Replies) {
  const page = await open(settings);
  await page.click('Manage staff access');
  return page;
}

export { accessEnded, directory, open, panel, self, signedIn, staff, submitted, unavailable };
export type { Replies };
