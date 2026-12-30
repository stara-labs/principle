import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import type { Pool } from 'pg';
import type { Scenario } from '../fixtures/access/firm-features.ts';
import type { Session } from '../fixtures/access/lifecycle.ts';
import { openPanel } from './feature-page.ts';

type Controls = Awaited<ReturnType<typeof openPanel>>;
const features = [
  ['member sign-in', 'viewOwnProfile'],
  ['membership management', 'manageMembers'],
  ['staff invitations', 'inviteMembers'],
] as const;

async function selectFirm({ page, selector }: Controls, admin: Session, name: string) {
  await selector.selectOption(admin.firm);
  await page.getByRole('heading', { name, exact: true }).waitFor();
}

async function enable({ page, button }: Controls, feature: string) {
  await button('Enable ' + feature).click();
  await page.getByRole('combobox', { name: 'Reason' }).selectOption('approved_rollout');
  await button('Confirm enabling ' + feature).click();
  await button('Disable ' + feature).waitFor();
  await page.getByRole('status').filter({ hasText: 'Feature updated.' }).waitFor();
}

async function verifyFirm(t: TestContext, { operator, customer }: Scenario, controls: Controls,
  admin: Session, name: string, all: boolean) {
  await selectFirm(controls, admin, name);
  const entry = await customer.post('organization/entry', admin);
  assert.equal(entry.status, 200, name + ' / authorized customer session');
  const result = await entry.json().catch(() => null);
  assert.ok(result?.firm === admin.firm && result.member === admin.member, name + ' / verified actor');
  for (const [label, key] of features) {
    const enabled = all || key === 'viewOwnProfile';
    const next = enabled ? 'Disable ' : 'Enable ';
    await t.test(name + ' / persisted panel setting for ' + label, async () =>
      assert.ok(await controls.button(next + label).isVisible()));
    await t.test(name + ' / customer capability for ' + label, () =>
      assert.equal(result.capabilities?.[key], enabled));
  }
  const expected = all ? 200 : 403;
  await t.test(name + ' / read membership directory', async () =>
    assert.equal((await customer.post('admin/members', admin)).status, expected));
  await t.test(name + ' / read staff invitations', async () =>
    assert.equal((await operator.invitations(customer.origin, admin)).status, expected));
}

async function walkCustomerSettings(t: TestContext, scenario: Scenario, sender: Pool, driver: string) {
  const { customer, north, south, member } = scenario;
  await customer.restartCustomer([north, south], sender);
  const controls = await openPanel(scenario, driver);
  try {
    for (const [label] of features) await enable(controls, label);
    await selectFirm(controls, south, 'South Creek Partners');
    await enable(controls, 'member sign-in');
    await controls.page.reload();
    await verifyFirm(t, scenario, controls, north, 'North Shore Accounting', true);
    await verifyFirm(t, scenario, controls, south, 'South Creek Partners', false);
    await t.test('customer / member profile available', async () =>
      assert.equal((await customer.post('organization/profile', member)).status, 200));
    await t.test('customer / unrelated domain refused before dispatch', async () =>
      assert.equal((await customer.post('admin/invitations', north, {
        operation: 'issue', requestId: randomUUID(), firm: north.firm, email: 'person@example.org',
      })).status, 409));
    await t.test('customer / refused address created no offer', async () =>
      assert.equal((await customer.db.query(
        'SELECT FROM firm_access.staff_invitations WHERE organization_id=$1 AND work_email=$2',
        [north.firm, 'person@example.org'])).rowCount, 0));
    const reference = await customer.issue(north, 'colleague@example.test');
    const receipt = await customer.db.query('SELECT sender_ack_at IS NOT NULL AS accepted FROM firm_access.staff_actions WHERE invitation_id=$1', [reference]);
    await t.test('customer / exact invitation handoff persisted in staging sink', () =>
      assert.equal(receipt.rows[0]?.accepted, true));
  } finally {
    await controls.close();
  }
}

export { walkCustomerSettings };
