import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { ActivationHost } from '../../fixtures/onboarding/activation.ts';
import type { ActivationBrowser, OrganizationRequest } from '../../fixtures/onboarding/browser.ts';

type RecoveryCase = {
  host: ActivationHost;
  browser: ActivationBrowser;
  access: OrganizationRequest;
  described(name: string, instruction: string): Promise<boolean>;
  tenant: string;
  label: string;
  prefix: string;
  committed: boolean;
  offer: ActivationHost['south'];
};

async function interruptAcceptance(t: TestContext, scenario: RecoveryCase, reply: { status: number; orphan: string }) {
  const { host, browser, prefix, committed, described, label, offer } = scenario;
  const { db, events, origin } = host;
  const { context, page, button, capture } = browser;
  const expected = committed
    ? { status: 204, event: 'activation.committed' }
    : { status: 403, event: 'activation.unconfirmed' };
  // Interrupt the protected writer for one transaction. No durable success may escape it.
  if (!committed) await db.query('ALTER TABLE protected_audit.events RENAME TO unavailable_acceptance');
  try {
    await button('Accept invitation').press('Enter');
    await page.getByText('We couldn’t confirm setup').waitFor();
    assert.equal(reply.status, expected.status, prefix + 'server outcome before reply loss');
  } finally {
    if (!committed) await db.query('ALTER TABLE protected_audit.unavailable_acceptance RENAME TO events');
  }
  await t.test(prefix + 'recovery guidance', async () => assert.ok(await described('We couldn’t confirm setup', 'Don’t accept the invitation again')));
  await t.test(prefix + 'no browser credential', async () => assert.equal((await context.cookies()).length, 0));
  await t.test(prefix + 'operational event', () => assert.equal(events.at(-1), expected.event));
  await t.test(prefix + 'no firm disclosed', async () => assert.equal(await page.getByText(label).count(), 0));
  if (!committed) {
    await capture('interruption-light');
    await t.test(prefix + 'no session', async () => assert.equal((await db.query(
      'SELECT FROM firm_access.sessions WHERE organization_id=$1', [offer.firm])).rowCount, 0));
    await t.test(prefix + 'offer unconsumed', async () => assert.equal((await db.query(
      'SELECT FROM firm_access.invitations WHERE id=$1 AND consumed_at IS NULL', [offer.invitation])).rowCount, 1));
  } else {
    await context.addCookies([{ name: 'theme', value: 'dark', url: origin }]);
    await page.emulateMedia({ colorScheme: 'dark' });
    await capture('interruption-dark');
    assert.ok(reply.orphan, prefix + 'committed cookie intercepted');
    // A post-commit authentication must be later than the lost session, even at second precision.
    await db.query('SELECT pg_sleep(1.1)');
  }
}

async function checkRotatedSession(t: TestContext, scenario: RecoveryCase, orphan: string) {
  const { host, browser, prefix, label, offer, access, described } = scenario;
  const { db } = host;
  const { page, button, capture } = browser;
  await page.locator('h1:focus').filter({ hasText: label }).waitFor();
  await t.test(prefix + 'previous handle denied', async () => assert.equal((await access('entry', '', orphan)).status, 403));
  await t.test(prefix + 'one new live handle', async () => assert.equal((await db.query(
    'SELECT FROM firm_access.sessions WHERE organization_id=$1 AND revoked_at IS NULL', [offer.firm])).rowCount, 1));
  await t.test(prefix + 'one return receipt', async () => assert.equal((await db.query(
    "SELECT FROM protected_audit.events WHERE organization_id=$1 AND outcome='signed_in'", [offer.firm])).rowCount, 1));
  const deadline = await db.query(`UPDATE firm_access.sessions SET idle_until=now()+interval '2 minutes'
    WHERE organization_id=$1 AND revoked_at IS NULL RETURNING hard_until::text`, [offer.firm]);
  assert.equal(deadline.rowCount, 1, prefix + 'idle warning fixture');
  await page.reload();
  await button('Continue session').waitFor();
  await button('Show context').press('Enter');
  await page.getByRole('complementary').waitFor();
  await t.test(prefix + 'idle warning remains visible with context open', async () =>
    assert.ok(await page.getByText(/Your session will end soon/).isVisible()));
  await button('Continue session').press('Enter');
  await page.getByText('Session continued.').waitFor();
  await t.test(prefix + 'Continue preserves absolute cap', async () => assert.equal((await db.query(
    'SELECT hard_until::text FROM firm_access.sessions WHERE organization_id=$1 AND revoked_at IS NULL',
    [offer.firm])).rows[0]?.hard_until, deadline.rows[0].hard_until));
  await db.query(`UPDATE firm_access.sessions SET idle_until=now()
    WHERE organization_id=$1 AND revoked_at IS NULL`, [offer.firm]);
  await page.goto(host.origin + '/');
  await page.getByText('We couldn’t verify access').waitFor();
  await t.test(prefix + 'expired root hides firm', async () => assert.equal(await page.getByText(label).count(), 0));
  await t.test(prefix + 'no automatic retirement', async () =>
    assert.ok((await browser.context.cookies()).some((cookie: { name: string }) => cookie.name === '__Host-principle')));
  await button('Back to sign-in').press('Enter');
  await page.getByLabel('Firm code').waitFor();
  await t.test(prefix + 'retired before fresh credentials', async () =>
    assert.ok(!(await browser.context.cookies()).some((cookie: { name: string }) => cookie.name === '__Host-principle')));
  await t.test(prefix + 'firm code guidance', async () => assert.ok(await described('Firm code', 'Never enter a sign-in code')));
  await capture('return-dark');
}

async function signInWithFirmCode(t: TestContext, scenario: RecoveryCase) {
  const { host, browser, label, tenant } = scenario;
  const { db, freshProof } = host;
  const { calls, provider, page, button, password, code } = browser;
  // The post-retirement form has no invitation hint. Enter the contact-supplied
  // code and obtain an authentication strictly later than revocation.
  const manual = calls.length;
  await page.getByLabel('Firm code').fill(tenant);
  await button('Continue').press('Enter');
  await page.getByLabel('Password').waitFor();
  await db.query('SELECT pg_sleep(1.1)');
  provider.challenge = await freshProof(tenant);
  await password();
  await code();
  await page.locator('h1:focus').filter({ hasText: label }).waitFor();
  await t.test('manual firm code / fresh challenge', () => assert.deepEqual(calls.slice(manual),
    ['accounts:signInWithPassword', 'mfaSignIn:finalize']));
  await t.test('manual firm code / correct organization', async () =>
    assert.equal(await page.locator('h1').innerText(), label));
  await t.test('Harbor / invitation action absent after sign-in', async () =>
    assert.equal(await button('Invite a Firm Member').count(), 0));
  await t.test('Harbor / invitation guidance absent', async () =>
    assert.equal(await page.getByText(/Invite staff and check the status of pending invitations/).count(), 0));
  await browser.captureHome('excluded');
  await button('Sign out').press('Enter');
  await page.getByText('You signed out').waitFor();
}

async function recoverAfterLoss(t: TestContext, scenario: RecoveryCase, start: number, orphan: string) {
  const { host, browser, prefix, tenant, committed, described } = scenario;
  const { provider, page, button, password, code, calls } = browser;
  provider.challenge = await host.freshProof(tenant);
  await button('Sign in again').press('Enter');
  await page.getByLabel('Password').waitFor();
  await t.test(prefix + 'rotation guidance', async () => assert.ok(await described('Sign in with your work email', 'end your previous sessions')));
  await password();
  await code();
  if (committed) {
    await checkRotatedSession(t, scenario, orphan);
  } else {
    await page.getByText('We couldn’t verify access').waitFor();
    await page.getByText(/ask your onboarding contact/).waitFor();
  }
  await t.test(prefix + 'fresh same-tenant challenge', () => assert.deepEqual(calls.slice(start),
    ['accounts:signInWithPassword', 'mfaSignIn:finalize', 'accounts:signInWithPassword', 'mfaSignIn:finalize']));
  if (committed) await signInWithFirmCode(t, scenario);
}

async function loseActivationReply(t: TestContext, scenario: RecoveryCase) {
  const { host, browser, label, prefix, tenant, offer, committed } = scenario;
  const { origin, local, db } = host;
  const { calls, page, button, password, code } = browser;
  const start = calls.length;
  await page.goto(origin + '/activate#' + offer.firm + '/' + offer.invitation + '/' + tenant);
  await button('Verify work email').press('Enter');
  await password();
  await code();
  await page.getByRole('heading', { name: 'Join ' + label + ' as Organization Administrator?' }).waitFor();

  // Keep interception active through recovery so a silent resubmission cannot escape the count.
  const reply = { status: 0, orphan: '' };
  let submissions = 0;
  const target = '**/api/initial/activation';
  await page.route(target, async (route: { request(): { postData(): string }; abort(): Promise<void> }) => {
    submissions++;
    // Send through the real handler without letting Chromium receive the reply or cookie.
    const response = await local(origin + '/api/initial/activation', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: route.request().postData(),
    });
    reply.status = response.status;
    reply.orphan = response.headers.get('set-cookie')?.split(';')[0] ?? '';
    await route.abort();
  });
  try {
    await interruptAcceptance(t, scenario, reply);
    await recoverAfterLoss(t, scenario, start, reply.orphan);
    await t.test(prefix + 'one submission', () => assert.equal(submissions, 1));
    await t.test(prefix + 'membership count', async () => assert.equal((await db.query(
      'SELECT FROM firm_access.memberships WHERE organization_id=$1', [offer.firm])).rowCount, Number(committed)));
    await t.test(prefix + 'activation receipt count', async () => assert.equal((await db.query(
      "SELECT FROM protected_audit.events WHERE organization_id=$1 AND outcome='activated'", [offer.firm])).rowCount, Number(committed)));
  } finally {
    await page.unroute(target);
  }
}

async function checkActivationInterruptions(t: TestContext, host: ActivationHost, browser: ActivationBrowser,
  access: OrganizationRequest) {
  const { page, context, provider } = browser;
  await page.emulateMedia({ forcedColors: 'none', colorScheme: 'light' });
  const accessibility = await context.newCDPSession(page);
  async function described(name: string, instruction: string) {
    const { nodes } = await accessibility.send('Accessibility.getFullAXTree');
    return nodes.some((node: { name?: { value: string }; description?: { value: string } }) =>
      node.name?.value === name && node.description?.value?.includes(instruction));
  }
  for (const [tenant, label] of [['before', 'River Example'], ['after', 'Harbor Example']]) {
    const offer = await host.invite(label, tenant);
    provider.tenant = tenant;
    provider.challenge = await host.sign(tenant);
    const prefix = 'activation interruption / ' + tenant + ' commit / ';
    await loseActivationReply(t, { host, browser, access, described, tenant, prefix, label, offer, committed: tenant === 'after' });
  }
}

export { checkActivationInterruptions };
