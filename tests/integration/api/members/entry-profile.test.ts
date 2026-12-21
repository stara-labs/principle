import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { bounded, type Participant } from '../../fixtures/members/browser.ts';
import type { Entry, Recipient } from '../../fixtures/members/entry.ts';

type Capabilities = { inviteMembers: boolean; viewOwnProfile: boolean };

async function checkCapabilities(t: TestContext, actor: Participant, label: string, expected: Capabilities): Promise<string> {
  const scope = await actor.page.evaluate(async () => {
    const response = await fetch('/api/organization/entry', {
      method: 'POST', headers: { 'content-type': 'application/json' },
    });
    return response.ok && await response.json();
  }).catch(bounded('read ' + label + ' membership'));
  assert.ok(typeof scope?.member === 'string' && scope.member, label + ' / known membership for profile boundary');
  await t.test(label + ' / invitation capability', () =>
    assert.equal(scope.capabilities?.inviteMembers, expected.inviteMembers));
  await t.test(label + ' / own profile capability', () =>
    assert.equal(scope.capabilities?.viewOwnProfile, expected.viewOwnProfile));
  await t.test(label + ' / no management capability in staff entry rollout', () =>
    assert.equal(scope.capabilities?.manageMembers, false));
  return scope.member;
}

async function checkMemberHome(t: TestContext, entry: Entry, recipient: Recipient, administrator: string) {
  const { inbox, label, firm } = entry;
  const { key, member } = recipient;
  const { page, heading, button } = member;
  await heading(label);
  await page.getByText('Firm Member', { exact: true }).waitFor();
  await t.test(key + ' / home explains the profile and client information boundary', async () =>
    assert.ok(await page.getByText('Check your name and work email on your profile. Don’t enter client information here.',
      { exact: true }).isVisible()));
  await t.test(key + ' / no invite action', async () => assert.equal(await button('Invite a Firm Member').count(), 0));
  await t.test(key + ' / no pending invitation access', async () =>
    assert.equal(await member.status('/api/admin/invitations'), 403));
  await t.test(key + ' / administrator profile denied', async () =>
    assert.equal(await member.status('/api/organization/profile', {}, administrator), 403));
  const attempts = inbox.length;
  const write = await member.status('/api/admin/invitations', {
    operation: 'issue', firm, requestId: randomUUID(), email: 'team@example.test',
  });
  await t.test(key + ' / cannot issue invitations', () => assert.equal(write, 409));
  await t.test(key + ' / denied action sends nothing', () => assert.equal(inbox.length, attempts));
  return checkCapabilities(t, member, key, { inviteMembers: false, viewOwnProfile: true });
}

async function checkRecoveryHelp(t: TestContext, member: Participant) {
  const { page } = member;
  await member.capture('home');
  await page.locator('summary').press('Enter');
  await t.test('staff help / authorized reset contact', async () =>
    assert.ok(await page.getByText(/Firm Members should ask an authorized firm administrator/).isVisible()));
  await t.test('staff help / shared device sign-out guidance', async () =>
    assert.ok(await page.getByText('For support, privacy requests or accessible alternatives, use the same contact. Sign out on shared devices.',
      { exact: true }).isVisible()));
  await t.test('staff help / replace the authenticator', async () =>
    assert.ok(await page.getByText(/enroll a replacement authenticator/).isVisible()));
  await page.locator('summary').press('Enter');
}

async function checkOwnProfile(t: TestContext, recipient: Recipient, otherEmail: string, capture = false) {
  const { key, member, person } = recipient;
  const { press, page, button } = member;
  await press('View your profile');
  await page.locator('h2:focus').filter({ hasText: 'Your profile' }).waitFor();
  await page.getByText(person.name, { exact: true }).waitFor().catch(bounded('expected own profile name'));
  await page.getByText(person.email, { exact: true }).waitFor().catch(bounded('expected own profile address'));
  await t.test(key + ' / other member absent', async () =>
    assert.equal(await page.getByText(otherEmail).count().catch(bounded('check other profile absence')), 0));
  const back = button('Back to organization');
  await t.test(key + ' / profile return is a bordered button', async () =>
    assert.equal(await back.evaluate((node: HTMLElement) => getComputedStyle(node).borderTopStyle), 'solid'));
  if (capture) await member.capture('profile');
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await page.emulateMedia({ forcedColors: 'active' });
  await t.test(key + ' / profile reflows at double text size', async () =>
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)));
  await press('Back to organization');
  await t.test(key + ' / return restores focus', async () =>
    assert.ok(await button('View your profile').evaluate((node: HTMLElement) => document.activeElement === node)));
}

export { checkCapabilities, checkMemberHome, checkOwnProfile, checkRecoveryHelp };
