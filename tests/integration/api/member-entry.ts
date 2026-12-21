import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Pool } from 'pg';
import type { Login } from './initial-invitation.ts';
import type { Setup } from '../fixtures/members/administrator.ts';
import type { Participant } from '../fixtures/members/browser.ts';
import { invite, memberEntry, type Entry, type Roles } from '../fixtures/members/entry.ts';
import {
  checkAcceptanceFirst, checkCancellationFirst, checkConfirmation, checkDeniedProofs, checkLostReply,
} from './members/entry-activation.test.ts';
import { checkCapabilities, checkMemberHome, checkOwnProfile, checkRecoveryHelp } from './members/entry-profile.test.ts';
import { checkMemberRollout } from './members/entry-rollout.test.ts';

async function activateOwner(t: TestContext, entry: Entry) {
  const { owner, label } = entry;
  await owner.verify(entry.ownerLink);
  await owner.heading('Join ' + label + ' as Organization Administrator?');
  await owner.press('Accept invitation');
  await owner.heading(label);
  await t.test('administrator / compact profile action', async () => assert.equal(
    await owner.button('View your profile').evaluate((node: HTMLElement) => node.offsetHeight), 28));
  await owner.press('Invite a Firm Member');
}

async function checkNoPendingInvites(owner: Participant) {
  await owner.press('Refresh list');
  await owner.page.getByText('No pending invitations.', { exact: true }).waitFor();
  await owner.page.locator('fieldset:enabled').waitFor();
}

async function checkEntryResults(t: TestContext, entry: Entry) {
  const { db, firm, events } = entry;
  const counts = await db.query(`SELECT m.role, count(DISTINCT m.id)::int AS memberships,
    count(DISTINCT s.membership_id)::int AS signed_in, count(s.token_hash)::int AS sessions
    FROM firm_access.memberships m LEFT JOIN firm_access.sessions s
      ON s.organization_id=m.organization_id AND s.membership_id=m.id AND s.revoked_at IS NULL
    WHERE m.organization_id=$1 AND m.active GROUP BY m.role ORDER BY m.role`, [firm]);
  await t.test('staff entry / distinct memberships by role', () =>
    assert.deepEqual(counts.rows.map(row => [row.role, row.memberships]), [['administrator', 1], ['member', 2]]));
  await t.test('staff entry / distinct signed-in memberships by role', () =>
    assert.deepEqual(counts.rows.map(row => [row.role, row.signed_in]), [['administrator', 1], ['member', 2]]));
  await t.test('staff entry / correct sessions by role', () =>
    assert.deepEqual(counts.rows.map(row => [row.role, row.sessions]), [['administrator', 1], ['member', 2]]));
  await t.test('staff entry / one success signal per member', () =>
    assert.equal(events.filter(event => event === 'staff.committed').length, 2));
  await t.test('staff entry / only bounded signals', () =>
    assert.ok(events.every(event => ['activation.verified', 'activation.committed', 'staff.verified',
      'staff.unconfirmed', 'staff.committed', 'return.committed', 'entry.denied'].includes(event))));
}

// Use one administrator and two separate browsers. The first acceptance must
// survive a stale cancellation. The second must recover from a lost HTTP reply.
async function checkMemberEntry(t: TestContext, db: Pool, login: Login, setup: Setup, roles: Roles) {
  const entry = await memberEntry(t, db, login, setup, roles);
  const { owner, first, second } = entry;
  await activateOwner(t, entry);
  await checkCancellationFirst(t, entry);
  const administrator = await checkCapabilities(t, owner, 'administrator', { inviteMembers: true, viewOwnProfile: true });

  const accepted = await invite(entry, first, 'staff 1');
  await checkDeniedProofs(t, entry, accepted);
  await owner.press('Cancel invitation'); // Keep confirmation open while acceptance commits.
  await checkConfirmation(t, entry, accepted);
  await accepted.member.capture('confirm');
  await accepted.member.press('Accept invitation');
  const memberId = await checkMemberHome(t, entry, accepted, administrator);
  await checkRecoveryHelp(t, accepted.member);
  await checkAcceptanceFirst(t, entry);
  await checkOwnProfile(t, accepted, second.email, true);
  await checkNoPendingInvites(owner);

  const recovered = await invite(entry, second, 'staff 2');
  await checkConfirmation(t, entry, recovered);
  await checkLostReply(t, entry, recovered);
  await checkMemberHome(t, entry, recovered, administrator);
  await checkOwnProfile(t, recovered, first.email);
  await checkNoPendingInvites(owner);
  await checkEntryResults(t, entry);

  await checkMemberRollout(t, entry, accepted, memberId);
}

export { checkMemberEntry };
