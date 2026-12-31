import { isDeepStrictEqual } from 'node:util';
import { act } from 'react';
import { expect, it } from 'vitest';
import {
  accessEnded, directory, panel, self, staff, submitted, unavailable, type Replies,
} from '../fixtures/access/member-panel';

it('focuses the review before a consequential action', async () => {
  const page = await panel();
  await page.click('Suspend');
  expect(document.activeElement?.textContent === 'Suspend access?').toBe(true);
});

it('restores focus to the triggering action on cancel', async () => {
  const page = await panel();
  const trigger = page.find('Remove from firm');
  await page.click('Remove from firm');
  await page.click('Cancel');
  expect(document.activeElement === trigger).toBe(true);
});

it('explains that removal is permanent before submitting', async () => {
  const page = await panel();
  await page.click('Remove from firm');
  expect(page.mount.textContent?.includes('Removal is permanent')).toBe(true);
});

it('keeps staff access mounted during a submitted change when Home is pressed', async () => {
  const pending = Promise.withResolvers<Response>();
  const page = await panel({ result: pending.promise });
  await page.click('Suspend');
  await page.click('Confirm suspension');
  const home = page.mount.querySelector<HTMLAnchorElement>('nav a');
  if (!home) throw new Error('Missing Home link');
  await act(async () => home.click());
  await act(async () => pending.resolve(Response.json({ outcome: 'changed' })));
  expect(page.find('Refresh staff list')).toBeDefined();
});

it('does not request a change on cancel', async () => {
  const page = await panel();
  await page.click('Suspend');
  await page.click('Cancel');
  expect(page.actions.length).toBe(0);
});

for (const [status, label, confirm, operation] of [
  ['active', 'Suspend', 'Confirm suspension', 'suspend'],
  ['active', 'Remove from firm', 'Remove permanently', 'remove'],
  ['suspended', 'Remove from firm', 'Remove permanently', 'remove'],
  ['suspended', 'Reactivate', 'Restore as Firm Member', 'reactivate'],
]) {
  it('submits only the reviewed ' + status + ' member ' + operation + ' command', async () => {
    const list = Response.json({ ...directory, members: [self, { ...staff, status }] });
    const page = await panel({ list });
    await page.click(label);
    await page.click(confirm);
    const command = submitted(page.actions);
    if (typeof command.requestId !== 'string') throw new Error('Expected a membership request identifier');
    expect(isDeepStrictEqual(command, {
      target: staff.id, version: staff.version, role: staff.role, operation, requestId: command.requestId, token: null,
    })).toBe(true);
  });
}

async function suspend(result: Response, refresh?: Response) {
  const page = await panel({ result, refresh });
  await page.click('Suspend');
  await page.click('Confirm suspension');
  return page;
}

for (const [kind, result, message] of [
  ['completed', () => Response.json({ outcome: 'changed' }), 'Access updated.'],
  ['historical replay', () => Response.json({ outcome: 'replayed' }), 'Already processed. Check the current status.'],
  ['stale review', () => unavailable(409), 'Change unavailable.'],
  ['unknown', () => unavailable(503), 'Change unconfirmed.'],
  ['incomplete', () => new Response('{'), 'Change unconfirmed.'],
  ['confirmed cutoff', () => unavailable(410), accessEnded],
] as const) {
  it('reports ' + kind + ' accurately after confirmation', async () => {
    expect((await suspend(result())).mount.textContent?.includes(message)).toBe(true);
  });
}

it('never resubmits an uncertain change', async () => {
  expect((await suspend(unavailable(503))).actions.length).toBe(1);
});

it('refreshes after a replay before showing current actions', async () => {
  const refresh = Response.json({ ...directory, members: [self, { ...staff, status: 'suspended' }] });
  const page = await suspend(Response.json({ outcome: 'replayed' }), refresh);
  expect(page.find('Reactivate') !== undefined).toBe(true);
});

it('hides stale controls if the post-change read fails', async () => {
  const page = await suspend(unavailable(503), unavailable(503));
  expect(page.find('Suspend') === undefined).toBe(true);
});

async function verify(settings?: Replies) {
  const list = Response.json({ ...directory, members: [self, { ...staff, status: 'suspended', role: 'administrator' }] });
  const page = await panel({ ...settings, list });
  await page.click('Reactivate');
  await page.click('Restore as Organization Administrator');
  const submit = async () => {
    const form = page.mount.querySelector('form');
    if (!form) throw new Error('Missing administrator verification');
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  };
  return { ...page, submit };
}

it('does not imply session rotation during step-up', async () => {
  expect((await verify()).mount.textContent?.includes('end your previous sessions')).toBe(false);
});

it('blocks restoration on password-only verification', async () => {
  const page = await verify({ provider: Response.json({ idToken: 'password-only' }) });
  await page.submit();
  expect(page.actions.length).toBe(0);
});

it('waits for administrator MFA before applying a confirmed role', async () => {
  const page = await verify();
  await page.submit();
  expect(page.find('Verify and reactivate') !== undefined).toBe(true);
});

it('submits the role bound to the reviewed administrator after MFA', async () => {
  const page = await verify();
  await page.submit();
  await page.submit();
  expect(submitted(page.actions).role === 'administrator').toBe(true);
});

it('ignores a late MFA response after cancellation', async () => {
  const pending = Promise.withResolvers<Response>();
  const page = await verify({ verify: pending.promise });
  await page.submit();
  await page.submit();
  await page.click('Cancel');
  await act(async () => pending.resolve(Response.json({ idToken: 'fixture' })));
  expect(page.actions.length).toBe(0);
});
