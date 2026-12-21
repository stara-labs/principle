import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { TestContext } from 'node:test';
import { command, type ServerFixture } from '../../fixtures/access/lifecycle.ts';
import { bounded, capture, type Page, type PageFor } from '../../fixtures/access/member-browser.ts';

const manage = 'Manage staff access';

async function homes(t: TestContext, enabled: Page, excluded: Page) {
  for (const [label, page, count] of [['included', enabled, 1], ['excluded', excluded, 0]] as const) {
    await t.test('membership page / ' + label + ' control count', async () =>
      assert.equal(await page.getByRole('button', { name: manage }).count(), count));
    await t.test('membership page / ' + label + ' has no invitation action', async () =>
      assert.equal(await page.getByRole('button', { name: 'Invite a Firm Member' }).count(), 0));
    await capture(page, 'management-' + label);
  }
  await excluded.getByRole('button', { name: 'Sign out' }).press('Enter');
  await excluded.getByRole('heading', { name: 'You signed out' }).waitFor();
  await t.test('membership page / excluded administrator can sign out', async () =>
    assert.equal((await excluded.context().cookies()).length, 0));
}

async function withdraw(t: TestContext, fixture: ServerFixture, page: Page, otherFirm: string) {
  const press = (name: string) => page.getByRole('button', { name, exact: true }).press('Enter');
  await press(manage);
  await page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Robin' }) })
    .getByRole('button', { name: /^Suspend · / }).press('Enter').catch(bounded('review before withdrawal'));
  await page.getByRole('heading', { name: 'Suspend access?' }).waitFor();

  // Keep the real confirmation open across withdrawal. SQL must refuse
  // both the stale submission and the UI's subsequent fresh directory read.
  await fixture.restart({ organization: true, membershipManagement: [otherFirm] });
  const [write, read] = await Promise.all([
    page.waitForResponse('**/api/admin/members/change'), page.waitForResponse('**/api/admin/members'),
    press('Confirm suspension'),
  ]).catch(bounded('submit after withdrawal'));
  await t.test('membership page / denied stale confirmation', () => assert.equal(write.status(), 409));
  await t.test('membership page / denied fresh read after withdrawal', () => assert.equal(read.status(), 403));
  await page.getByRole('heading', { name: 'We couldn’t verify access' }).waitFor();
  await t.test('membership page / stale directory cleared', async () => assert.equal(await page.getByRole('article').count(), 0));
  await page.reload();
  await page.getByRole('heading', { name: 'Cedar Example' }).waitFor();
  await t.test('membership page / entry reflects withdrawal', async () =>
    assert.equal(await page.getByRole('button', { name: manage }).count(), 0));
}

async function soleAdministrator(t: TestContext, fixture: ServerFixture, pageFor: PageFor) {
  const { admin, backup, firm } = await fixture.team();
  const member = await fixture.staff(admin, 'Taylor');
  try {
    await fixture.restart({ organization: true, membershipManagement: [firm] });
    const target = await fixture.find(backup, admin);
    const suspend = await fixture.change(backup, command(target, 'suspend', await fixture.sign(backup)));
    assert.equal(suspend.status, 200, 'sole administrator / initial administrator suspended');
    assert.equal((await fixture.find(backup, admin)).status, 'suspended', 'sole administrator / confirmed standing');
    const first = await pageFor(backup);
    await t.test('sole administrator / fresh sign-in reaches management', async () =>
      assert.ok(await first.getByRole('button', { name: manage }).isVisible()));
    // Sign in again with a later authenticator proof, rotating the old handle.
    await delay(1100);
    const second = await pageFor(backup);
    const [entry] = await Promise.all([first.waitForResponse('**/api/organization/entry'), first.reload()]);
    await t.test('sole administrator / repeated sign-in retires previous session', () => assert.equal(entry.status(), 403));
    await second.getByRole('button', { name: manage }).press('Enter');
    const row = second.getByRole('article').filter({ has: second.getByRole('heading', { name: 'Taylor' }) });
    await row.getByRole('button', { name: /^Suspend · / }).press('Enter').catch(bounded('sole administrator reviews suspension'));
    await second.getByRole('button', { name: 'Confirm suspension' }).press('Enter');
    await row.getByText(/Suspended/).waitFor().catch(bounded('sole administrator sees new standing'));
    await t.test('sole administrator / panel action cuts off member', async () =>
      assert.equal((await fixture.post('organization/entry', member)).status, 410));
    await t.test('sole administrator / both entries attributed to current administrator', async () =>
      assert.equal((await fixture.db.query(`SELECT FROM protected_audit.events WHERE organization_id=$1
        AND actor_id=$2 AND actor_role='administrator' AND reason='staff_onboarding' AND outcome='entered'`,
      [firm, backup.member])).rowCount, 2));
  } finally {
    await fixture.restart();
  }
}

async function rolloutPage(t: TestContext, fixture: ServerFixture, pageFor: PageFor) {
  await soleAdministrator(t, fixture, pageFor);
  const included = await fixture.team();
  const excluded = await fixture.team('Aspen Example');
  const member = await fixture.staff(included.admin, 'Robin');
  try {
    await fixture.restart({ organization: true, membershipManagement: [included.firm] });
    const page = await pageFor(included.admin);
    await homes(t, page, await pageFor(excluded.admin, 'Aspen Example'));
    await withdraw(t, fixture, page, excluded.firm);
  } finally {
    await fixture.restart();
  }
  await t.test('membership page / stale command leaves member session open', async () =>
    assert.equal((await fixture.post('organization/entry', member)).status, 200));
}

export { rolloutPage };
