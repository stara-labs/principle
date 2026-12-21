import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';

// Playwright is installed only in the disposable browser environment.
type RequestEvent = { request(): { method(): string } };
type InterceptedRoute = RequestEvent & {
  fetch(): Promise<{ status(): number }>;
  abort(): Promise<void>;
};

async function openInvitationPage(t: TestContext, origin: string, token: string) {
  const { chromium } = await import(process.env.INVITE_BROWSER!);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
    page.setDefaultTimeout(5000);
    const url = origin + '/admin/invitations';
    assert.equal((await page.goto(url)).status(), 403);
    const switchSession = (value: string) => page.context().addCookies([{
      url: origin.replace('http:', 'https:'), name: '__Host-principle', value,
      secure: true, httpOnly: true, sameSite: 'Strict',
    }]);
    await switchSession(token);
    assert.equal((await page.goto(url)).status(), 200);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const text = (value: string) => page.getByText(value, { exact: true }).waitFor();
    async function act(name: string) {
      const [response] = await Promise.all([
        page.waitForResponse((response: RequestEvent) => response.request().method() === 'POST'),
        button(name).press('Enter'),
      ]);
      assert.equal(response.status(), 200, 'invitation-page / ' + name);
      await page.locator('fieldset:enabled').waitFor();
    }
    async function issue(address: string) {
      const input = page.getByLabel('Work email', { exact: true });
      await input.fill(address);
      await input.press('Tab');
      await t.test('invitation-page / send action focused', async () =>
        assert.ok(await button('Send invitation').evaluate((node: HTMLElement) => document.activeElement === node)));
      await act('Send invitation');
      await text(address);
    }
    async function cancel() {
      await button('Cancel invitation').press('Enter');
      await act('Confirm cancellation');
      await text('No pending invitations.');
    }
    return { page, browser, switchSession, button, text, act, issue, cancel };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

type InvitationPage = Awaited<ReturnType<typeof openInvitationPage>>;

async function checkSwitchingFirms(t: TestContext, { page, text, switchSession, button }: InvitationPage,
  token: string, other: string) {
  await text('No pending invitations.');
  const address = page.getByLabel('Work email', { exact: true });
  await address.fill('unsent@example.test');
  await switchSession(other);
  await button('Refresh list').click();
  await page.getByText(/Your firm changed/).waitFor();
  await t.test('invitation-page / address cleared', async () => assert.equal((await address.inputValue()) === '', true));
  await switchSession(token);
  await page.reload();
  await text('No pending invitations.');
}

async function checkLostReply(t: TestContext, { page, text, button, act, cancel }: InvitationPage, mail: string[]) {
  // Drop both the committed response and the first follow-up read.
  // Manual recovery must reuse the original action, including after a failed read.
  const start = mail.length;
  let committed = 0;
  await page.route('**/api/admin/invitations', async (route: InterceptedRoute) => {
    if (route.request().method() === 'POST') committed = (await route.fetch()).status();
    await route.abort();
  }, { times: 2 });
  await page.getByLabel('Work email', { exact: true }).fill('recover@example.test');
  await button('Send invitation').press('Enter');
  await page.getByText(/Invitations unavailable/).waitFor();
  await button('Refresh list').click();
  await t.test('invitation-page / committed before lost response', () => assert.equal(committed, 200));
  await t.test('invitation-page / first send', () => assert.equal(mail.length, start + 1));
  await act('Retry issue');
  await text('recover@example.test');
  await t.test('invitation-page / retry does not send', () => assert.equal(mail.length, start + 1));
  await cancel();
}

async function checkRecoveryAndCorrection(t: TestContext, fixture: InvitationPage, mail: string[]) {
  const { page, text, issue, cancel, button, act } = fixture;
  await issue('lost@example.test');
  const count = mail.length;
  const status = page.getByRole('status');
  await t.test('invitation-page / unconfirmed status', async () => assert.match(await status.innerText(), /Delivery unconfirmed/));
  await button('Cancel invitation').press('Enter');
  await t.test('invitation-page / back action focused', async () =>
    assert.ok(await button('Go back').evaluate((node: HTMLElement) => document.activeElement === node)));
  await button('Go back').press('Enter');
  await page.locator('button[data-action="cancel"]:focus').waitFor();
  await act('Check delivery');
  await text('Accepted for delivery');
  await t.test('invitation-page / accepted status', async () => assert.match(await status.innerText(), /Accepted for delivery/));
  await t.test('invitation-page / no send on recovery', () => assert.equal(mail.length, count));
  const expiry = await page.locator('time').getAttribute('datetime');
  await act('Resend');
  await button('Check delivery').waitFor();
  await t.test('invitation-page / resend preserves expiry', async () => assert.equal(await page.locator('time').getAttribute('datetime'),expiry));
  await t.test('invitation-page / single resend', () => assert.equal(mail.length, count + 1));
  await button('Correct email').press('Enter');
  await page.getByLabel('New work email').fill('fixed@example.test');
  await act('Cancel and replace');
  await text('fixed@example.test');
  await t.test('invitation-page / old address removed', async () => assert.equal(await page.getByText('lost@example.test').count(), 0));
  await cancel();
}

async function checkUnsuccessfulDelivery(t: TestContext, fixture: InvitationPage, mail: string[]) {
  const { page, issue, cancel, button, act } = fixture;
  const status = page.getByRole('status');
  await issue('failed@example.test');
  await t.test('invitation-page / failure shown', async () => assert.match(await status.innerText(), /Sending failed/));
  await cancel();
  await page.emulateMedia({ forcedColors: 'active' });
  await issue('unknown@example.test');
  const before = mail.length;
  await act('Check delivery');
  await t.test('invitation-page / no send after denial', () => assert.equal(mail.length, before));
  await t.test('invitation-page / resend unavailable', async () => assert.equal(await button('Resend').count(), 0));
  await t.test('invitation-page / page fits viewport', async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)));
  await cancel();
}

async function exercisePage(t: TestContext, origin: string, token: string, other: string, mail: string[]) {
  const fixture = await openInvitationPage(t, origin, token);
  try {
    await checkSwitchingFirms(t, fixture, token, other);
    await checkLostReply(t, fixture, mail);
    await checkRecoveryAndCorrection(t, fixture, mail);
    await checkUnsuccessfulDelivery(t, fixture, mail);
  } finally {
    await fixture.browser.close();
  }
}

export { exercisePage };
