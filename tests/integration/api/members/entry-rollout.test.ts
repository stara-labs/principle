import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { bounded } from '../../fixtures/members/browser.ts';
import { invite, type Entry, type Recipient } from '../../fixtures/members/entry.ts';
import { checkConfirmation } from './entry-activation.test.ts';
import { checkCapabilities } from './entry-profile.test.ts';

async function checkExcludedOffer(t: TestContext, entry: Entry, offer: Recipient, invitation: string) {
  const { origin, provider, firm } = entry;
  const { member, person } = offer;
  const anonymousRefusals = async () => (await entry.db.query(`SELECT FROM protected_audit.staff_issuance
    WHERE operation='accept' AND outcome='denied' AND reason='authority'
      AND num_nonnulls(organization_id,actor_id,verified_email,actor_role,invitation_id,target_id)=0`)).rows.length;
  const before = await anonymousRefusals();
  const token = await provider.proof(person);
  const verification = await member.context.request.post(origin + '/api/staff/verification', {
    headers: { origin }, data: { token, firm, invitation },
  }).catch(bounded('check excluded verification'));
  await t.test('excluded offer / direct verification denied', () => assert.equal(verification.status(), 403));
  await t.test('excluded offer / no firm details', async () => assert.equal((await verification.body()).length, 0));
  await t.test('excluded offer / verification refusal omits unconfirmed identities', async () =>
    assert.equal(await anonymousRefusals(), before + 1));

  // The confirmation still holds a proof verified before rollout changed.
  const [activation] = await Promise.all([
    member.page.waitForResponse(origin + '/api/staff/activation'),
    member.press('Accept invitation'),
  ]).catch(bounded('submit previously verified invitation'));
  await t.test('excluded offer / stale confirmation denied by server', () => assert.equal(activation.status(), 403));
  await t.test('excluded offer / activation refusal omits unconfirmed identities', async () =>
    assert.equal(await anonymousRefusals(), before + 2));
  await member.heading('We couldn’t confirm setup');
  await t.test('excluded offer / no session cookie', async () => assert.equal((await member.context.cookies()).length, 0));
}

async function checkExcludedMember(t: TestContext, entry: Entry, accepted: Recipient, memberId: string) {
  const { member, person } = accepted;
  await t.test('excluded member / existing session denied entry', async () =>
    assert.equal(await member.status('/api/organization/entry', {}), 403));
  await t.test('excluded member / direct own profile denied', async () =>
    assert.equal(await member.status('/api/organization/profile', {}, memberId), 403));
  await member.press('View your profile');
  await member.heading('We couldn’t verify access');
  await t.test('excluded member / stale profile control clears firm details', async () =>
    assert.equal(await member.page.getByText(entry.label).count(), 0));

  // Use a fresh cookie jar. The first acceptance predates the recovery
  // challenge for the second member, so this proof is strictly newer.
  const returning = await entry.participant(person);
  await returning.page.goto(entry.origin + '/sign-in');
  await returning.page.getByLabel('Firm code').fill(entry.provider.tenant);
  await returning.press('Continue');
  const [signIn] = await Promise.all([
    returning.page.waitForResponse(entry.origin + '/api/initial/sign-in'),
    returning.authenticate(),
  ]).catch(bounded('sign in after exclusion'));
  await t.test('excluded member / fresh challenge denied', () => assert.equal(signIn.status(), 403));
  await returning.heading('We couldn’t verify access');
  await t.test('excluded member / no return cookie', async () =>
    assert.equal((await returning.context.cookies()).length, 0));
}

async function checkExcludedAdministrator(t: TestContext, { owner, label }: Entry) {
  await owner.page.reload();
  await owner.heading(label);
  const administrator = await checkCapabilities(t, owner, 'excluded administrator', {
    inviteMembers: true, viewOwnProfile: false,
  });
  await t.test('excluded administrator / profile hidden', async () =>
    assert.equal(await owner.button('View your profile').count(), 0));
  await t.test('excluded administrator / profile denied', async () =>
    assert.equal(await owner.status('/api/organization/profile', {}, administrator), 403));
  await t.test('excluded administrator / invitation action remains visible', async () =>
    assert.ok(await owner.button('Invite a Firm Member').isVisible()));
  await owner.capture('admin-excluded');
  await owner.press('Invite a Firm Member');
  await owner.page.locator('fieldset:enabled article').waitFor();
  await t.test('excluded administrator / pending invitation remains manageable', async () =>
    assert.ok(await owner.button('Cancel invitation').isVisible()));
}

// Compare the actual grant and receipt counts before and after the denied requests.
// Scope to member events because the administrator still legitimately enters.
async function inspectOffer({ db, firm }: Entry, invitation: string) {
  const { rows } = await db.query(`SELECT expires_at::text,
      (SELECT count(*)::int FROM firm_access.memberships WHERE staff_invitation_id=$2) AS grants,
      (SELECT count(*)::int FROM firm_access.sessions WHERE organization_id=$1) AS sessions,
      (SELECT count(*)::int FROM protected_audit.events WHERE organization_id=$1 AND actor_role='member') AS receipts
    FROM firm_access.staff_invitations
    WHERE organization_id=$1 AND id=$2 AND accepted_at IS NULL AND retired_at IS NULL`, [firm, invitation]);
  assert.equal(rows.length, 1, 'rollout / original offer remains pending');
  return rows[0];
}

async function checkMemberOnly(t: TestContext, entry: Entry, accepted: Recipient, memberId: string) {
  const { owner, label, firm } = entry;
  await entry.restart({ organization: true, memberEntry: [firm] });
  await owner.page.reload();
  await owner.heading(label);
  await checkCapabilities(t, owner, 'profile-only administrator', { inviteMembers: false, viewOwnProfile: true });
  await t.test('member entry only / no invitation control', async () =>
    assert.equal(await owner.button('Invite a Firm Member').count(), 0));
  await t.test('member entry only / no invitation route', async () =>
    assert.equal(await owner.status('/api/admin/invitations'), 404));
  await t.test('member entry only / own profile remains available', async () =>
    assert.ok(await owner.button('View your profile').isVisible()));
  await t.test('member entry only / home describes the available profile action', async () =>
    assert.ok(await owner.page.getByText('Check your name and work email on your profile. Don’t enter client information here.',
      { exact: true }).isVisible()));
  await owner.capture('admin-profile-only');
  await t.test('member entry only / previous member session remains valid', async () =>
    assert.equal(await accepted.member.status('/api/organization/profile', {}, memberId), 200));
}

async function checkMemberRollout(t: TestContext, entry: Entry, accepted: Recipient, memberId: string) {
  const offer = await invite(entry, entry.pending, 'pending before exclusion');
  await checkConfirmation(t, entry, offer);
  const invitation = new URL(offer.link).hash.slice(1).split('/')[1];
  const before = await inspectOffer(entry, invitation);

  const signalStart = entry.events.length;
  await entry.restart({ organization: true, staffInvitations: [entry.firm], memberEntry: [randomUUID()] });
  await checkExcludedOffer(t, entry, offer, invitation);
  await checkExcludedMember(t, entry, accepted, memberId);
  await checkExcludedAdministrator(t, entry);
  const refusals = new Set(entry.events.slice(signalStart));
  await t.test('excluded firm / bounded refusal signals only', () =>
    assert.ok(isDeepStrictEqual(refusals, new Set(['staff.unconfirmed', 'return.unconfirmed', 'entry.denied']))));
  const after = await inspectOffer(entry, invitation);
  await t.test('excluded offer / original deadline', () => assert.equal(after.expires_at, before.expires_at));
  await t.test('excluded offer / no membership', () => assert.equal(after.grants, 0));
  await t.test('excluded firm / no new sessions', () => assert.equal(after.sessions, before.sessions));
  await t.test('excluded firm / no member success receipts', () => assert.equal(after.receipts, before.receipts));
  await checkMemberOnly(t, entry, accepted, memberId);
}

export { checkMemberRollout };
