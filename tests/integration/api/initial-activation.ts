import { addSecondAdmin } from '../fixtures/access/second-admin.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import type { Pool } from 'pg';
import type { Invitations } from '../../../apps/api/src/invitations.ts';
import { sessionDigest } from '../../../apps/api/src/request-guard.ts';
import type { Dispatch } from '../../../apps/operator/server/operator-panel.ts';
import { activationHost, type ActivationHost } from '../fixtures/onboarding/activation.ts';
import type { InitialInvitations, Login } from '../fixtures/operator/approvals.ts';
import { observeInitial } from '../fixtures/operator/panel.ts';
import { checkBrowserActivation } from './onboarding/activation-browser.ts';

async function checkDenials(t: TestContext, host: ActivationHost) {
  const { db, north, south, sign, post, observer, invite, account } = host;
  const valid = await sign('north');
  const denied = async (reason: string, offer: Dispatch, token: string) => {
    const result = await post(offer, token);
    assert.equal(result.status, 403, reason + ' / neutral denial');
    await t.test(reason + ' / no session cookie', () => assert.equal(result.headers.has('set-cookie'), false));
    await t.test(reason + ' / empty response', async () => assert.equal(await result.text(), ''));
  };
  await denied('incomplete MFA', north, await sign('north', false));
  await denied('other recipient', north, await sign('north', true, 'other@example.test'));
  await denied('other tenant', south, valid);
  const closed = await invite('Closed Example', 'closed');
  const closedToken = await sign('closed');
  await db.query('UPDATE firm_access.organizations SET active=false WHERE id=$1', [closed.firm]);
  await denied('inactive firm', closed, closedToken);
  await db.query('UPDATE firm_access.organizations SET active=true WHERE id=$1', [closed.firm]);
  await db.query(`UPDATE firm_access.invitations SET issued_at=now()-interval '11 minutes',
    expires_at=now()-interval '1 minute' WHERE id=$1`, [closed.invitation]);
  await denied('expired', closed, closedToken);
  const cancelled = await invite('Cancelled Example', 'cancelled');
  await db.query('UPDATE firm_access.invitations SET cancelled_at=now() WHERE id=$1', [cancelled.invitation]);
  await denied('cancelled', cancelled, await sign('cancelled'));
  const delayed = await invite('Delayed Example', 'delayed', true);
  let reads = 0;
  let observed = false;
  // The delivery evidence changes after preview but before the activation recheck.
  account.duringRead = async () => {
    if (++reads === 2) observed = await observeInitial(observer, { attempt: delayed.attempt, verdict: 'failed' });
  };
  try {
    await denied('late delivery failure', delayed, await sign('delayed'));
  } finally {
    account.duringRead = undefined;
  }
  assert.ok(observed, 'delivery failure recorded during verification');
  const pending = await db.query('SELECT FROM firm_access.invitations WHERE id=$1 AND consumed_at IS NULL', [delayed.invitation]);
  await t.test('late delivery failure / invitation remains unused', () => assert.equal(pending.rowCount, 1));
  account.disabled = true;
  try {
    await denied('disabled account', north, valid);
  } finally {
    account.disabled = false;
  }
  return { valid, denied };
}

async function activateNorth(t: TestContext, host: ActivationHost) {
  const { db, north, post } = host;
  const { valid, denied } = await checkDenials(t, host);
  const preview = await post(north, valid, 'verification');
  await t.test('preview / no cookie', () => assert.equal(preview.headers.has('set-cookie'), false));
  await t.test('preview / exact firm label', async () => assert.deepEqual(await preview.json(), { name: 'North Example' }));
  assert.equal((await db.query('SELECT FROM firm_access.sessions')).rowCount, 0, 'preview must precede session creation');
  const race = await Promise.all([post(north, valid), post(north, valid)]);
  assert.deepEqual(race.map(result => result.status).sort(), [204, 403], 'activation race / one winner');
  for (const reply of race) {
    assert.equal(reply.headers.has('set-cookie'), reply.status === 204, 'activation race / cookie only for winner');
    await t.test('activation race / empty ' + reply.status + ' response', async () => assert.equal(await reply.text(), ''));
  }
  await denied('replay', north, valid);

  const handle = race.find(reply => reply.status === 204)!.headers.get('set-cookie')!.split(';')[0];
  return { handle, valid };
}

async function checkListAuditFailure(t: TestContext, host: ActivationHost, member: string, read: () => Promise<Response>) {
  const { db, north } = host;
  await db.query('ALTER TABLE protected_audit.staff_issuance RENAME TO unavailable_receipts');
  try {
    const denied = await read();
    await t.test('North / list stays denied during receipt failure', () => assert.equal(denied.status, 403));
    const evidence = await db.query(`SELECT FROM protected_audit.staff_failures
      WHERE organization_id=$1 AND actor_id=$2 AND operation='list' AND stage='denial'`, [north.firm, member]);
    await t.test('North / protected list failure attributed', () => assert.equal(evidence.rowCount, 1));

    await db.query('ALTER TABLE protected_audit.staff_failures RENAME TO unavailable_failures');
    try {
      const unavailable = await read();
      await t.test('North / list unavailable without protected evidence', () => assert.equal(unavailable.status, 503));
      await t.test('North / no list or error details', async () => assert.equal(await unavailable.text() === '{}', true));
    } finally {
      await db.query('ALTER TABLE protected_audit.unavailable_failures RENAME TO staff_failures');
    }
  } finally {
    await db.query('ALTER TABLE protected_audit.unavailable_receipts RENAME TO staff_issuance');
  }
}

// North has a real administrator session but only South can invite staff.
// Both claims must leave the protected denial with the authenticated actor.
async function checkExcludedFirm(t: TestContext, host: ActivationHost, cookie: string, member: string) {
  const { db, north, south, local, origin, staffDeliveries } = host;
  const url = origin + '/api/admin/invitations';
  const headers = { origin, cookie, 'content-type': 'application/json' };
  const denialCount = async (operation: string) => (await db.query(`SELECT FROM protected_audit.staff_issuance
    WHERE operation=$3 AND outcome='denied' AND organization_id=$1 AND actor_id=$2
      AND actor_role='administrator' AND invitation_id IS NULL AND target_id IS NULL`, [north.firm, member, operation])).rows.length;
  const beforeList = await denialCount('list');
  const read = () => local(url, { headers });
  const list = await read();
  await t.test('North / staff list denied', () => assert.equal(list.status, 403));
  await t.test('North / staff list discloses nothing', async () => assert.ok(await list.text() === '{}'));
  await t.test('North / list denial attributed to North', async () =>
    assert.equal(await denialCount('list'), beforeList + 1));
  await checkListAuditFailure(t, host, member, read);
  const email = 'invitee@example.test';
  const reference = randomUUID();
  for (const [label, firm, command] of [
    ['own firm', north.firm, { operation: 'issue', email }],
    ['claimed South firm', south.firm, { operation: 'issue', email }],
    ['check', north.firm, { operation: 'check', reference }],
    ['resend', north.firm, { operation: 'resend', reference }],
    ['cancel', north.firm, { operation: 'cancel', reference }],
    ['correct', north.firm, { operation: 'correct', reference, email }],
  ] as const) {
    const before = await denialCount(command.operation);
    const attempt = await local(url, {
      method: 'POST', headers,
      body: JSON.stringify({ ...command, firm, requestId: randomUUID() }),
    });
    const prefix = 'North / ' + label + ' / ';
    await t.test(prefix + 'invitation denied', () => assert.equal(attempt.status, 409));
    await t.test(prefix + 'no reference disclosed', async () => assert.ok(await attempt.text() === '{}'));
    await t.test(prefix + 'denial attributed to North', async () => assert.equal(await denialCount(command.operation), before + 1));
  }
  await t.test('North / no staff offer in either firm', async () => assert.equal((await db.query(
    'SELECT FROM firm_access.staff_invitations WHERE organization_id IN ($1,$2)', [north.firm, south.firm])).rowCount, 0));
  await t.test('North / no staff delivery', () => assert.equal(staffDeliveries(), 0));
}

async function enterNorth(t: TestContext, host: ActivationHost) {
  const { db, north, south, local, origin } = host;
  const { handle, valid } = await activateNorth(t, host);
  const access = (action: string, member = '', cookie = handle, source = origin) =>
    local(origin + '/api/organization/' + action, {
      method: 'POST', headers: { origin: source, cookie, 'content-type': 'application/json', ...(member ? { 'x-principle-member': member } : {}) },
    });
  for (const [name, header] of [['malformed', '__Host-principle=bad'], ['duplicate', handle + '; ' + handle]]) {
    await t.test('logout / ' + name + ' credential denied', async () => assert.equal((await access('logout', '', header)).status, 403));
  }
  await t.test('organization / missing session denied', async () => assert.equal((await access('entry', '', '')).status, 403));
  await t.test('organization / foreign origin denied', async () => assert.equal((await access('entry', '', handle, 'https://other.example.test')).status, 403));
  await db.query('ALTER TABLE protected_audit.events RENAME TO unavailable_entry');
  try {
    assert.equal((await access('entry')).status, 503, 'entry requires protected audit');
  } finally {
    await db.query('ALTER TABLE protected_audit.unavailable_entry RENAME TO events');
  }
  const entry = await access('entry');
  assert.equal(entry.status, 200, 'organization / authorized entry before member lookup');
  await t.test('organization / private response', () => assert.equal(entry.headers.get('cache-control'), 'private, no-store'));
  const { member, capabilities, ...view } = await entry.json();
  const binding = await db.query(`SELECT FROM firm_access.sessions
    WHERE organization_id=$1 AND membership_id::text=$2 AND token_hash=$3`,
    [north.firm, member, sessionDigest(handle.split('=')[1])]);
  assert.equal(binding.rowCount, 1, 'organization / member belongs to the activated firm and session');
  await t.test('organization / exact firm and role', () => assert.deepEqual(view, { name: 'North Example', firm: north.firm, role: 'administrator' }));
  await t.test('North / invitations unavailable to administrator', () =>
    assert.deepEqual(capabilities, { inviteMembers: false, viewOwnProfile: false, manageMembers: false }));
  await checkExcludedFirm(t, host, handle, member);
  await t.test('organization / foreign logout denied', async () => assert.equal((await access('logout', south.firm)).status, 403));
  await t.test('organization / own clock available', async () => assert.equal((await access('time', member)).status, 200));
  await t.test('organization / one protected entry', async () => assert.equal((await db.query(`SELECT FROM protected_audit.events
    WHERE organization_id=$1 AND actor_id=$2 AND outcome='entered'`, [north.firm, member])).rowCount, 1));
  return { access, member, valid };
}

type NorthSession = Awaited<ReturnType<typeof enterNorth>>;

async function activateSouth(t: TestContext, host: ActivationHost, access: NorthSession['access']) {
  const { post, south } = host;
  const proof = await host.sign('south');
  if (process.env.INVITE_BROWSER) {
    await checkBrowserActivation(t, host, access, proof, process.env.INVITE_BROWSER);
    return; // The browser signs out as part of its cross-tab recovery scenario.
  }
  const result = await post(south, proof);
  assert.equal(result.status, 204, 'organization / second session created');
  assert.ok(result.headers.has('set-cookie'), 'second session cookie required');
  const cookie = result.headers.get('set-cookie')!.split(';')[0];
  const entry = await access('entry', '', cookie);
  assert.equal(entry.status, 200, 'South / authorized entry required before reading capabilities');
  await t.test('South / administrator can invite staff', async () =>
    assert.deepEqual((await entry.json()).capabilities, { inviteMembers: true, viewOwnProfile: false, manageMembers: false }));
  return cookie;
}

async function checkSessionLimits(t: TestContext, host: ActivationHost, session: NorthSession) {
  const { db, events, north, south } = host;
  const { access, member } = session;
  await t.test('activation / one commit per accepted invitation', () => assert.equal(events.filter(event => event === 'activation.committed').length, process.env.INVITE_BROWSER ? 3 : 2));
  const rows = await db.query(`SELECT FROM firm_access.sessions s
    JOIN firm_access.memberships m ON m.id=s.membership_id AND m.organization_id=s.organization_id
    JOIN protected_audit.events e ON e.actor_id=m.id AND e.organization_id=m.organization_id
    WHERE m.role='administrator' AND m.active AND e.outcome='activated'
      AND s.idle_until-s.started_at=interval '1 hour' AND s.hard_until-s.started_at=interval '8 hours'
      AND s.organization_id IN ($1,$2)`, [north.firm, south.firm]);
  await t.test('activation / scoped audited administrator sessions', () => assert.equal(rows.rowCount, 2));
  await db.query("UPDATE firm_access.sessions SET idle_until=now()+interval '2 minutes' WHERE membership_id=$1", [member]);
  const continued = await access('continue', member);
  assert.equal(continued.status, 200, 'organization / Continue response before remaining time');
  await t.test('organization / idle time refreshed', async () => assert.ok((await continued.json()).remainingMs > 3_500_000));
  await addSecondAdmin(db, member);
  await db.query('UPDATE firm_access.memberships SET active=false WHERE id=$1', [member]);
  await db.query('UPDATE firm_access.memberships SET active=true WHERE id=$1', [member]);
  await t.test('organization / suspension ends entry', async () => assert.equal((await access('entry')).status, 403));
  await t.test('organization / no continuation after suspension', async () => assert.equal((await access('continue', member)).status, 503));
  assert.equal((await access('logout', member)).status, 204, 'organization / first logout');
}

async function checkReturn(t: TestContext, host: ActivationHost, session: NorthSession) {
  const { db, account, freshProof, local, origin } = host;
  const { access, member, valid } = session;
  const returning = (token: string) => local(origin + '/api/initial/sign-in', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ token }),
  });
  await t.test('return / prior proof refused', async () => assert.equal((await returning(valid)).status, 403));
  await db.query('SELECT pg_sleep(1.1)');
  const fresh = await freshProof('north');
  account.disabled = true;
  try {
    await t.test('return / disabled account refused', async () => assert.equal((await returning(fresh)).status, 403));
  } finally {
    account.disabled = false;
  }
  const returnRace = await Promise.all([returning(fresh), returning(fresh)]);
  const winner = returnRace.find(result => result.status === 204)?.headers.get('set-cookie')?.split(';')[0];
  assert.ok(winner, 'return / simultaneous sign-in produced a handle');
  await t.test('return / one duplicate denied', () => assert.equal(returnRace.filter(result => result.status === 403).length, 1));
  await db.query('SELECT pg_sleep(1.1)');
  const next = await freshProof('north');
  await db.query('ALTER TABLE protected_audit.events RENAME TO unavailable_return');
  try {
    await t.test('return / receipt outage blocks issue', async () => assert.equal((await returning(next)).status, 403));
  } finally {
    await db.query('ALTER TABLE protected_audit.unavailable_return RENAME TO events');
  }
  await t.test('return / failed rotation preserves prior handle', async () => assert.equal((await access('entry', '', winner)).status, 200));
  assert.equal((await access('logout', member, winner)).status, 204, 'return / logout');
}

async function checkInitialActivation(t: TestContext, db: Pool, login: Login, setup: InitialInvitations, staff: Invitations) {
  const host = await activationHost(db, login, setup, staff);
  try {
    // The browser and HTTP cases must observe the same two memberships and receipts.
    const north = await enterNorth(t, host);
    const southCookie = await activateSouth(t, host, north.access);
    await checkSessionLimits(t, host, north);
    await checkReturn(t, host, north);
    if (southCookie !== undefined) {
      const reply = await north.access('logout', '', southCookie);
      assert.equal(reply.status, 204, 'organization / second logout');
      await t.test('organization / second session closed', async () => assert.equal((await north.access('entry', '', southCookie)).status, 403));
    }
  } finally {
    await host.close();
  }
}

export { checkInitialActivation };
