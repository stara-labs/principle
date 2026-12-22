import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { TestContext } from 'node:test';
import { rolloutPage } from './lifecycle/rollout-page.ts';
import type { ServerFixture, Session } from '../fixtures/access/lifecycle.ts';
import {
  bounded, capture, launchMembershipBrowser, signedInPages, signIn, type Page, type PageFor,
} from '../fixtures/access/member-browser.ts';

const manage = 'Manage staff access';

function luminance(rgb: string) {
  const channels = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(rgb);
  assert.ok(channels, 'staff access / opaque computed colors');
  const [r, g, b] = channels.slice(1).map(channel => {
    const value = Number(channel) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function directoryControls(page: Page) {
  const action = (name: string) => page.getByRole('button', { name, exact: true });
  const row = (name: string) => page.getByRole('article').filter({ has: page.getByRole('heading', { name }) });
  const current = row('Synthetic Administrator');
  const member = row('Robin');
  const second = row('Harper');
  const suspend = member.getByRole('button', { name: /^Suspend · / });
  return { page, action, current, member, second, suspend };
}

type Controls = ReturnType<typeof directoryControls>;

async function reviewByKeyboard(t: TestContext, controls: Controls, affected: Page) {
  const { page, action, current, suspend } = controls;
  const focused = (el: HTMLElement) => el === document.activeElement;
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    [...document.querySelectorAll('main, main article, main button, main input')].every(el => el.scrollWidth <= el.clientWidth));
  await t.test('staff access / member has no directory control', async () =>
    assert.equal(await affected.getByRole('button', { name: manage }).count(), 0));
  await action(manage).press('Enter');
  await suspend.waitFor().catch(bounded('find staff action'));
  await t.test('staff access / no self control', async () =>
    assert.equal(await current.getByRole('button').count().catch(bounded('self control count')), 0));
  await capture(page, 'staff-access');
  await page.setViewportSize({ width: 320, height: 800 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await t.test('staff access / directory reflows at 320px and double text', async () => assert.ok(await fits()));
  await page.emulateMedia({ forcedColors: 'active' });
  for (let step = 0; step < 8 && !await suspend.evaluate(focused); step++) await page.keyboard.press('Tab');
  assert.ok(await suspend.evaluate(focused), 'staff access / Tab reaches the member suspension action');
  await t.test('staff access / forced colors retain visible keyboard focus', async () =>
    assert.ok(await suspend.evaluate((el: HTMLElement) => {
      const style = getComputedStyle(el);
      return style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2;
    })));
  await page.keyboard.press('Enter');
  await action('Confirm suspension').waitFor();
  await t.test('staff access / confirmation reflows at 320px and double text', async () => assert.ok(await fits()));
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  assert.ok(await action('Cancel').evaluate(focused), 'staff access / Tab reaches confirmation cancellation');
  await page.keyboard.press('Enter');
  await suspend.waitFor().catch(bounded('cancel returns to directory'));
  await t.test('staff access / Cancel restores keyboard focus', async () => assert.ok(await suspend.evaluate(focused)));
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ forcedColors: 'none' });
}

async function checkMemberCutoff(t: TestContext, controls: Controls, affected: Page, staff: Session, origin: string) {
  const { page, action, member, suspend } = controls;
  await suspend.press('Enter').catch(bounded('review suspension'));
  await action('Confirm suspension').press('Enter');
  await member.getByText(/Suspended/).waitFor().catch(bounded('verify suspension'));
  await affected.reload();
  await affected.getByRole('heading', { name: 'Return to your firm' }).waitFor();
  await t.test('staff access / affected session cleared', async () => assert.equal((await affected.context().cookies()).length, 0));
  await t.test('staff access / affected member returns to sign-in', () => assert.ok(affected.url() === origin + '/sign-in'));
  await t.test('staff access / known cutoff message', async () => assert.equal(await affected.getByText(
    'You no longer have access to this firm. Contact your firm administrator if you think this is a mistake.',
    { exact: true }).isVisible(), true));
  await capture(affected, 'access-ended');

  await member.getByRole('button', { name: /^Reactivate · / }).press('Enter').catch(bounded('review restoration'));
  await action('Restore as Firm Member').waitFor();
  await capture(page, 'restore');
  await action('Restore as Firm Member').press('Enter');
  await member.getByText(/Active/).waitFor().catch(bounded('verify restoration'));
  await delay(1100);
  await signIn(affected, staff);
  await t.test('staff access / restored member can sign in again', async () =>
    assert.equal(await affected.getByRole('button', { name: 'View your profile' }).isVisible(), true));
  await member.getByRole('button', { name: /^Remove from firm · / }).press('Enter').catch(bounded('review removal'));
  await action('Remove permanently').press('Enter');
  await member.getByText(/Removed/).waitFor().catch(bounded('verify removal'));
  await t.test('staff access / removal leaves no actions', async () =>
    assert.equal(await member.getByRole('button').count().catch(bounded('removed control count')), 0));
}

// Submit the administrator action while the other administrator's directory
// request is pending, then release the reply after they have navigated away.
async function suspendDuringRead(t: TestContext, controls: Controls, pageFor: PageFor, backup: Session) {
  const { action, second } = controls;
  const other = await pageFor(backup);
  const endpoint = '**/api/admin/members';
  const gate = Promise.withResolvers<void>();
  await other.route(endpoint, async (route: { continue(): Promise<void> }) => {
    await gate.promise;
    await route.continue();
  }, { times: 1 });
  try {
    await Promise.all([other.waitForRequest(endpoint),
      other.getByRole('button', { name: manage }).press('Enter')]).catch(bounded('hold directory read'));
    await other.getByRole('button', { name: 'Back to organization' }).press('Enter');
    await other.getByRole('button', { name: manage }).waitFor();
    await action('Verify and suspend').press('Enter');
    await second.getByText(/Suspended/).waitFor().catch(bounded('verify administrator suspension'));
  } finally {
    gate.resolve();
  }
  await other.getByRole('heading', { name: 'Return to your firm' }).waitFor();
  await t.test('staff access / verified administrator action terminates the other handle', async () =>
    assert.equal((await other.context().cookies()).length, 0));
  await t.test('staff access / delayed cutoff clears scoped home after Back', async () =>
    assert.equal(await other.getByRole('heading', { name: 'Cedar Example' }).count().catch(bounded('firm heading after cutoff')), 0));
  await t.test('staff access / delayed cutoff retains guidance after Back', async () =>
    assert.ok(await other.getByText(/You no longer have access to this firm/).isVisible()));
}

async function verifyAdministrator(t: TestContext, controls: Controls, pageFor: PageFor, admin: Session, backup: Session) {
  const { page, action, second } = controls;
  for (const { operation, name, confirmation } of [
    { operation: 'suspend', name: /^Suspend · /, confirmation: 'Confirm suspension' },
    { operation: 'remove', name: /^Remove from firm · /, confirmation: 'Remove permanently' },
  ]) {
    const suspending = operation === 'suspend';
    await second.getByRole('button', { name })
      .press('Enter').catch(bounded('review administrator ' + operation));
    await action(confirmation).press('Enter');
    await page.getByLabel('Work email').waitFor();
    if (suspending) {
      await capture(page, 'administrator-verification');
      await t.test('staff access / verification instruction spacing', async () =>
        assert.equal(await page.locator('h3 + p#signin-instruction').evaluate((node: HTMLElement) =>
          node.getBoundingClientRect().top - node.previousElementSibling!.getBoundingClientRect().bottom), 3));
    }
    await page.getByLabel('Work email').fill(admin.email).catch(bounded('verify administrator address'));
    await page.getByLabel('Password').fill('synthetic-only').catch(bounded('verify administrator password'));
    await action('Verify identity').press('Enter');
    const confirm = action('Verify and ' + operation);
    await confirm.waitFor();
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      await confirm.hover();
      const [fg, bg] = await confirm.evaluate((el: HTMLElement) =>
        [getComputedStyle(el).color, getComputedStyle(el).backgroundColor]);
      const values = [luminance(fg), luminance(bg)];
      const ratio = (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05);
      t.diagnostic('staff access / ' + operation + ' hover contrast ' + colorScheme + ' ' + ratio.toFixed(2));
      await t.test('staff access / ' + operation + ' hover contrast ' + colorScheme, () =>
        assert.ok(ratio >= 4.5, 'minimum 4.5:1 contrast, observed ' + ratio.toFixed(2)));
    }
    if (suspending) {
      assert.ok(await page.getByLabel('Six-digit code').inputValue() === '', 'staff access / blank code before capture');
      await capture(page, 'administrator-code');
    }
    await page.getByLabel('Six-digit code').fill('000000').catch(bounded('complete administrator MFA'));
    if (suspending) await suspendDuringRead(t, controls, pageFor, backup);
    else {
      await confirm.press('Enter');
      await second.getByText(/Removed/).waitFor().catch(bounded('verify administrator removal'));
    }
  }
  await page.reload();
  await action(manage).waitFor();
  await t.test('staff access / acting administrator keeps access', async () =>
    assert.equal(await action(manage).isVisible(), true));
}

// Only the provider is substituted. The built page, server, session,
// membership transaction and receipt writer all use their normal contracts.
async function membershipPage(t: TestContext, fixture: ServerFixture, browserPath: string) {
  const { admin, backup } = await fixture.team();
  const staff = await fixture.staff(admin, 'Robin');
  const browser = await launchMembershipBrowser(browserPath);
  try {
    const pageFor = signedInPages(browser, fixture);
    // A fresh whole-second provider proof must postdate the previous session.
    await delay(1100);
    const page = await pageFor(admin);
    const affected = await pageFor(staff);
    const controls = directoryControls(page);
    await reviewByKeyboard(t, controls, affected);
    await checkMemberCutoff(t, controls, affected, staff, fixture.origin);
    await verifyAdministrator(t, controls, pageFor, admin, backup);
    await rolloutPage(t, fixture, pageFor);
  } finally {
    await browser.close();
  }
}

export { membershipPage };
