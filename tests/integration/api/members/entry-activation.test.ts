import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { bounded } from '../../fixtures/members/browser.ts';
import { send, type Entry, type Recipient } from '../../fixtures/members/entry.ts';

async function checkCancellationFirst(t: TestContext, entry: Entry) {
  const { owner, cancelled, participant, label } = entry;
  // Cancellation commits while the recipient still holds the link.
  const retired = await send(entry, cancelled);
  await owner.press('Cancel invitation');
  await owner.press('Confirm cancellation');
  await owner.page.getByText('Invitation cancelled.', { exact: true }).waitFor();
  const denied = await participant(cancelled);
  await denied.verify(retired);
  await denied.heading('This invitation can’t be used');
  await denied.page.getByText(/ask your firm administrator/).waitFor();
  await t.test('cancel first / no session', async () => assert.equal((await denied.context.cookies()).length, 0));
  await t.test('cancel first / no firm disclosure', async () =>
    assert.equal(await denied.page.getByText(label).count().catch(bounded('check neutral recovery')), 0));
  await denied.capture('cancelled');
}

async function checkDeniedProofs(t: TestContext, entry: Entry, recipient: Recipient) {
  const { provider, cancelled, firm, origin } = entry;
  const { link, person, member: { context } } = recipient;
  const [, reference] = new URL(link).hash.slice(1).split('/');
  const [noMfa, foreign, other] = await Promise.all([
    provider.proof(person, false), provider.proof(person, true, 'other'), provider.proof(cancelled),
  ]);
  for (const [reason, token] of [
    ['no MFA', noMfa], ['foreign firm', foreign], ['different mailbox', other],
  ] as const) {
    const response = await context.request.post(origin + '/api/staff/activation', {
      headers: { origin }, data: { token, firm, invitation: reference, displayName: person.name },
    }).catch(bounded('submit staff verification'));
    await t.test('staff activation denied / ' + reason, () => assert.equal(response.status(), 403));
  }
  assert.equal((await context.cookies()).length, 0, 'staff denials / no session before joining');
}

async function checkConfirmation(t: TestContext, entry: Entry, recipient: Recipient) {
  const { origin, label } = entry;
  const { key, link, person, member } = recipient;
  const { page, context, button, heading } = member;
  await member.verify(link);
  await heading('Join ' + label + ' as Firm Member?');
  await t.test(key + ' / invitation removed from location', () => assert.ok(page.url() === origin + '/join'));
  await t.test(key + ' / confirmation has no session', async () => assert.equal((await context.cookies()).length, 0));
  const name = page.getByLabel('Display name');
  await t.test(key + ' / wrong firm directs the recipient to their administrator', async () =>
    assert.ok(await page.getByText('If this is not your firm, close this page and contact your firm administrator.',
      { exact: true }).isVisible()));
  await t.test(key + ' / display name has linked instructions', async () =>
    assert.equal(await name.getAttribute('aria-describedby'), 'name-help'));
  await t.test(key + ' / profile name and administrator visibility explained', async () =>
    assert.equal(await page.locator('#name-help').innerText(),
      'Enter your name as you’d like it to appear on your profile. Your firm’s administrators can see it.'));
  await name.fill(person.name).catch(bounded('enter display name'));
  await name.press('Tab');
  await t.test(key + ' / keyboard reaches accept', async () =>
    assert.ok(await button('Accept invitation').evaluate((node: HTMLElement) => document.activeElement === node)));
}

async function checkAcceptanceFirst(t: TestContext, entry: Entry) {
  const { owner } = entry;
  await owner.press('Confirm cancellation');
  await owner.page.getByText(/Cancellation unconfirmed/).waitFor();
  await t.test('accept first / no false cancellation', async () =>
    assert.equal(await owner.page.getByText('Invitation cancelled.', { exact: true }).count(), 0));
  await owner.press('Retry cancel');
  await owner.page.locator('button:enabled').filter({ hasText: 'Dismiss' }).waitFor();
  await t.test('accept first / retry still unconfirmed', async () =>
    assert.equal(await owner.page.getByText(/Cancellation unconfirmed/).count(), 1));
  await owner.press('Dismiss');
}

// The second recipient loses the HTTP response after a real commit.
// No browser cookie survives. Only a new managed challenge can return.
async function checkLostReply(t: TestContext, entry: Entry, recipient: Recipient) {
  const { db, local, origin, firm, label } = entry;
  const { member, link } = recipient;
  const { page, context, press, heading } = member;
  let orphan = '';
  let submissions = 0;
  let status = 0;
  await page.route('**/api/staff/activation', async (route: { request(): { postData(): string }; abort(): Promise<void> }) => {
    submissions++;
    const reply = await local(origin + '/api/staff/activation', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: route.request().postData(),
    });
    status = reply.status;
    orphan = reply.headers.get('set-cookie')?.split(';')[0] ?? '';
    await route.abort();
  });
  await press('Accept invitation');
  await heading('We couldn’t confirm setup');
  assert.equal(status, 204, 'staff recovery / committed response before interruption');
  assert.ok(orphan, 'staff recovery / session handle intercepted');
  await t.test('staff recovery / no browser credential', async () => assert.equal((await context.cookies()).length, 0));
  // The new proof must be strictly later than the previous session, including at second precision.
  await db.query('SELECT pg_sleep(1.1)');
  await press('Sign in again');
  await member.authenticate();
  await heading(label);
  await t.test('staff recovery / no automatic resubmission', () => assert.equal(submissions, 1));
  await t.test('staff recovery / previous handle retired', async () =>
    assert.equal((await local(origin + '/api/organization/entry', {
      method: 'POST', headers: { origin, cookie: orphan, 'content-type': 'application/json' },
    })).status, 403));
  await t.test('staff recovery / one protected acceptance receipt', async () =>
    assert.equal((await db.query(`SELECT FROM protected_audit.events
      WHERE organization_id=$1 AND invitation_id=$2 AND source='firm_access.accept_staff'
        AND outcome='activated'`, [firm, new URL(link).hash.slice(1).split('/')[1]])).rowCount, 1));
}

export { checkAcceptanceFirst, checkCancellationFirst, checkConfirmation, checkDeniedProofs, checkLostReply };
