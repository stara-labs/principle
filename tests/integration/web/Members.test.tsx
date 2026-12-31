import { isDeepStrictEqual } from 'node:util';
import { act } from 'react';
import { expect, it } from 'vitest';
import {
  accessEnded, directory, open, panel, self, signedIn, staff, unavailable,
} from '../fixtures/access/member-panel';

it('offers staff access to an enabled firm administrator', async () => {
  expect((await open()).find('Manage staff access') !== undefined).toBe(true);
});

it('closes the staff list on Home', async () => {
  const { mount, find } = await panel();
  const home = mount.querySelector<HTMLAnchorElement>('nav a');
  if (!home) throw new Error('Missing Home link');
  await act(async () => home.click());
  expect(find('Manage staff access')).toBeDefined();
});

it('keeps membership controls out of the default entry', async () => {
  const page = await open({ entry: Response.json({ ...signedIn, capabilities: undefined }) });
  expect(page.find('Manage staff access') === undefined).toBe(true);
});

it('skips directory requests for an invitation-only administrator', async () => {
  const entry = Response.json({ ...signedIn, capabilities: { inviteMembers: true, manageMembers: false } });
  expect((await open({ entry })).readsByMember.length).toBe(0);
});

it('ignores an obsolete membership control outside server capabilities', async () => {
  const entry = Response.json({ ...signedIn, capabilities: { inviteMembers: true }, manageMembers: true });
  expect((await open({ entry })).find('Manage staff access') === undefined).toBe(true);
});

it('does not expose invitations to a membership-only administrator', async () => {
  const entry = Response.json({ ...signedIn, capabilities: { manageMembers: true } });
  expect((await open({ entry })).find('Invite a Firm Member') === undefined).toBe(true);
});

it('returns known access loss to sign-in with the approved message', async () => {
  const page = await open({ entry: new Response(null, { status: 410 }) });
  expect(page.mount.textContent?.includes(accessEnded)).toBe(true);
});

it('binds the directory read to the actor from organization entry', async () => {
  expect(isDeepStrictEqual((await panel()).readsByMember, ['self'])).toBe(true);
});

it('withholds controls from a Firm Member even if the switch is on', async () => {
  const entry = Response.json({ ...signedIn, role: 'member' });
  expect((await open({ entry })).find('Manage staff access') === undefined).toBe(true);
});

it('clears the firm on a known cutoff during a session check', async () => {
  await open({ clock: unavailable(410) });
  expect(window.location.pathname === '/sign-in').toBe(true);
});

it('announces no other staff if only this administrator remains', async () => {
  const page = await panel({ list: Response.json({ ...directory, members: [self] }) });
  expect(page.mount.textContent?.includes('No other staff to display.')).toBe(true);
});

it('withholds self-actions', async () => {
  const page = await panel();
  const row = page.mount.querySelector('article');
  if (!row?.textContent?.includes('(you)')) throw new Error('Missing signed-in administrator');
  expect(row.querySelector('button') === null).toBe(true);
});

it('offers no reactivation or other action on a removed membership', async () => {
  const list = Response.json({ ...directory, members: [self, { ...staff, status: 'removed' }] });
  const page = await panel({ list });
  const row = page.mount.querySelector('article:last-of-type');
  if (!row?.textContent?.includes('Removed')) throw new Error('Missing retained membership');
  expect(row.querySelector('button') === null).toBe(true);
});

for (const [name, members] of [
  ['missing actor', [staff]],
  ['ambiguous target', [self, staff, staff]],
  ['unknown status', [self, { ...staff, status: 'unknown' }]],
  ['invalid role', [self, { ...staff, role: 'unknown' }]],
  ['missing version', [self, { ...staff, version: '' }]],
] as const) {
  it('discards the entire directory on ' + name, async () => {
    const list = Response.json({ ...directory, members });
    expect((await panel({ list })).mount.querySelector('article') === null).toBe(true);
  });
}

it('never presents an unknown denial as confirmed access loss', async () => {
  expect((await panel({ list: unavailable(403) })).mount.textContent?.includes('We couldn’t verify access')).toBe(true);
});

it('clears the directory on confirmed loss during refresh', async () => {
  const page = await panel({ refresh: unavailable(410) });
  await page.click('Refresh staff list');
  expect(page.mount.querySelector('article') === null).toBe(true);
});

it('clears a confirmed cutoff from the invitations list', async () => {
  const page = await open({ invitations: unavailable(410) });
  await page.click('Invite a Firm Member');
  expect(page.mount.textContent?.includes(accessEnded)).toBe(true);
});

it('handles access loss on Continue without keeping the directory open', async () => {
  const clock = Response.json({ remainingMs: 60000, deadline: 'idle' });
  const page = await panel({ clock, continuation: unavailable(410) });
  await page.click('Continue session');
  expect(page.mount.textContent?.includes(accessEnded)).toBe(true);
});

async function closeDuringRead(status: number, signOut = false) {
  const pending = Promise.withResolvers<Response>();
  const page = await panel({ list: pending.promise });
  await page.click('Back to organization');
  if (signOut) await page.click('Sign out');
  await act(async () => pending.resolve(status === 200 ? Response.json(directory) : unavailable(status)));
  return page;
}

it('retains the confirmed cutoff message when a slow directory reply arrives after Back', async () => {
  expect((await closeDuringRead(410)).mount.textContent?.includes(accessEnded)).toBe(true);
});

it('clears the scoped home on late confirmed cutoff', async () => {
  expect((await closeDuringRead(410)).mount.textContent?.includes(signedIn.name)).toBe(false);
});

it('returns to sign-in on late confirmed cutoff', async () => {
  await closeDuringRead(410);
  expect(window.location.pathname === '/sign-in').toBe(true);
});

it('keeps a closed directory private after a late success', async () => {
  expect((await closeDuringRead(200)).mount.querySelector('article') === null).toBe(true);
});

it('does not announce access loss after a late generic directory denial', async () => {
  expect((await closeDuringRead(403)).mount.textContent?.includes(signedIn.name)).toBe(true);
});

it('preserves completed sign-out when a late cutoff arrives', async () => {
  expect((await closeDuringRead(410, true)).mount.textContent?.includes('You signed out')).toBe(true);
});
