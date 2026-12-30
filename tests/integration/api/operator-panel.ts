import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { loadPrivilegeChecks } from '../../../apps/operator/server/database/operator.repository.ts';
import type { Dispatch } from '../../../apps/operator/server/operator-panel.ts';
import type { InitialInvitations, OperatorRoles } from '../fixtures/operator/approvals.ts';
import { observeInitial, operatorEmail, operatorFixture } from '../fixtures/operator/panel.ts';

const primary = 'principle_staging_operator_primary';

// These are fixed fixture signatures. Derive both commands from the same
// signature so a case cannot restore a different function by mistake.
function missingPermission(label: string, signature: string) {
  const target = 'EXECUTE ON FUNCTION firm_access.' + signature;
  return [label, `REVOKE ${target} FROM ${primary}`, `GRANT ${target} TO ${primary}`];
}

async function checkOperatorPrivileges(t: TestContext, db: Pool, { operator, observer, actor }: OperatorRoles) {
  const { verifyPrincipal, verifyObserver } = await loadPrivilegeChecks();
  const check = () => verifyPrincipal(operator, actor, operatorEmail);
  // Restore the exact grants before the next case, even on an unexpected result.
  await check();
  await t.test('operator startup rejects another email', () =>
    assert.rejects(verifyPrincipal(operator, actor, 'other@example.test'), /configuration unavailable/));
  await db.query('CREATE ROLE panel_group NOLOGIN');
  try {
    for (const [reason, change, restore] of [
      missingPermission('pending requests missing', 'pending_verifications(bytea)'),
      missingPermission('confirmation missing', 'confirm_recipient(bytea,uuid,uuid,text)'),
      missingPermission('queue missing', 'operator_queue(bytea)'),
      missingPermission('issue missing', 'panel_issue(bytea,uuid,uuid,text,text)'),
      ['intake authority', `GRANT EXECUTE ON FUNCTION firm_access.retire_synthetic(uuid) TO ${primary}`,
        `REVOKE EXECUTE ON FUNCTION firm_access.retire_synthetic(uuid) FROM ${primary}`],
      ['session column access', `GRANT SELECT(actor_id) ON firm_access.operator_sessions TO ${primary}`,
        `REVOKE SELECT(actor_id) ON firm_access.operator_sessions FROM ${primary}`],
      ['table access', `GRANT DELETE ON firm_access.operator_sessions TO ${primary}`,
        `REVOKE DELETE ON firm_access.operator_sessions FROM ${primary}`],
      ['role membership', `GRANT panel_group TO ${primary}`, `REVOKE panel_group FROM ${primary}`],
      ['elevated login', `ALTER ROLE ${primary} CREATEDB`, `ALTER ROLE ${primary} NOCREATEDB`],
    ]) {
      await db.query(change);
      try {
        await t.test('operator startup rejects ' + reason, () => assert.rejects(check(), /configuration unavailable/));
      } finally {
        await db.query(restore);
      }
    }
  } finally {
    await db.query('DROP ROLE panel_group');
  }
  await check();
  // Only the disposable cluster has this stub. The packaged migration suite tests the real sink.
  await db.query('CREATE SCHEMA operator_test');
  try {
    await db.query(`GRANT USAGE ON SCHEMA operator_test TO initial_observer;
      CREATE FUNCTION operator_test.receive(uuid,uuid,uuid,text) RETURNS boolean LANGUAGE sql AS 'SELECT false';
      REVOKE EXECUTE ON FUNCTION operator_test.receive(uuid,uuid,uuid,text) FROM PUBLIC`);
    await t.test('observer startup requires sink access', () =>
      assert.rejects(verifyObserver(observer), /configuration unavailable/));
    await db.query('GRANT EXECUTE ON FUNCTION operator_test.receive(uuid,uuid,uuid,text) TO initial_observer');
    await t.test('observer startup accepts its own login', () => assert.doesNotReject(verifyObserver(observer)));
  } finally {
    await db.query('DROP SCHEMA operator_test CASCADE');
  }
}

async function panelRequest(origin: string, panel: InitialInvitations['panel']) {
  const { signed } = panel;
  const path = origin + '/internal/onboarding';
  const api = origin + '/internal/api/onboarding';
  const cookie = '__Host-operator=' + panel.token;
  const list = async () => (await fetch(api, { headers: { cookie, ...signed } })).json();
  const item = (await list()).find((entry: { organization: string }) => entry.organization === 'River CPA');
  assert.ok(item, 'operator-panel / verified assignment required');
  const body = { key: item.key, email: item.email, confirm: 'issue', reason: 'initial_administrator_onboarding' };
  const post = (session: string, command = body, source = origin) => fetch(api, {
    method: 'POST', headers: { ...signed, cookie: session, origin: source, 'content-type': 'application/json' },
    body: JSON.stringify(command),
  });
  return { api, path, cookie, signed, origin, panel, item, body, post };
}

type PanelRequest = Awaited<ReturnType<typeof panelRequest>>;

async function checkRoot(t: TestContext, { origin, signed, cookie, panel }: PanelRequest) {
  const headers = { ...signed, cookie };
  const response = await fetch(origin, { headers, redirect: 'manual' });
  assert.equal(response.status, 303, 'operator root / temporary GET redirect required');
  await t.test('operator root / fixed same-origin destination', () =>
    assert.equal(response.headers.get('location'), '/internal/onboarding'));
  await t.test('operator root / session decision is never cached', () =>
    assert.equal(response.headers.get('cache-control'), 'private, no-store'));
  await t.test('operator root / no assignment data in the redirect', async () =>
    assert.equal(await response.text(), ''));

  for (const [label, credentials] of [
    ['missing session', signed],
    ['unrecognized session', { ...signed, cookie: '__Host-operator=' + panel.withoutMfa }],
    ['missing identity', { cookie }],
  ] as const) {
    await t.test('operator root / sign-in for ' + label, async () => {
      const result = await fetch(origin, { headers: credentials, redirect: 'manual' });
      assert.equal(result.headers.get('location'), '/internal/sign-in');
    });
  }
  await t.test('operator root / POST stays unrouted', async () =>
    assert.equal((await fetch(origin, { method: 'POST', headers, redirect: 'manual' })).status, 404));
  await t.test('operator root / no query-driven destination', async () =>
    assert.equal((await fetch(origin + '/?next=/internal/features', { headers, redirect: 'manual' })).status, 404));
}

async function checkDenials(t: TestContext, request: PanelRequest, deliveries: Dispatch[]) {
  const { signed, path, api, cookie, origin, panel, body, post } = request;
  for (const [index, jwt] of ['', ...panel.deniedIdentities].entries()) {
    const headers = { cookie, 'x-goog-iap-jwt-assertion': jwt };
    const before = panel.signals.length;
    await t.test('operator-panel / identity denied at panel ' + index, async () => assert.equal((await fetch(path, { headers })).status, 403));
    await t.test('operator-panel / identity denied on submission ' + index, async () => assert.equal((await fetch(api, { method: 'POST', headers: { ...headers, origin, 'content-type': 'application/json' },
      body: JSON.stringify(body) })).status, 403));
    await t.test('operator-panel / page and submit are ordinary identity denials ' + index, () =>
      assert.deepEqual(panel.signals.slice(before), ['denied', 'denied']));
  }
  for (const [index, denied] of ['', '__Host-operator=' + panel.withoutMfa, '__Host-principle=' + randomBytes(32).toString('base64url'),
    '__Host-operator=' + randomBytes(32).toString('base64url')].entries()) {
    await t.test('operator-panel / session denied at panel ' + index, async () => assert.equal((await fetch(path, { headers: { ...signed, cookie: denied } })).status, 403));
    await t.test('operator-panel / session denied on submission ' + index, async () => assert.equal((await post(denied)).status, 403));
  }
  await t.test('operator-panel / different address denied', async () => assert.equal((await post(cookie, { ...body, email: 'Different@example.test' })).status, 403));
  await t.test('operator-panel / missing reason denied', async () => assert.equal((await post(cookie, { ...body, reason: '' })).status, 403));
  await t.test('operator-panel / foreign origin denied', async () => assert.equal((await post(cookie, body, 'https://outside.example.test')).status, 403));
  await t.test('operator-panel / organization data unavailable', async () => assert.equal((await fetch(origin + '/organization', { headers: { cookie, ...signed } })).status, 404));
  assert.equal(deliveries.length, 0, 'operator-panel / no unauthorized delivery');
}

async function openAssignment(t: TestContext, request: PanelRequest, driver: string) {
  const { origin, panel, signed, path } = request;
  const { chromium } = await import(driver);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 720 } });
    page.setDefaultTimeout(8000);
    await page.context().addCookies([{ name: '__Host-operator', value: panel.token, url: origin.replace('http:', 'https:'),
      secure: true, httpOnly: true, sameSite: 'Strict' }]);
    const start = Date.now();
    await page.clock.install({ time: new Date(start) });
    await page.clock.pauseAt(new Date(start + 1000));
    await page.setExtraHTTPHeaders(signed);
    await page.goto(origin + '/');
    await t.test('operator root / browser follows the redirect to onboarding', () => assert.equal(page.url(), path));
    await page.getByText('Staging').waitFor();
    const firm = page.locator('section').filter({ hasText: 'River CPA' });
    const confirm = async (name: string, email: string) => {
      const input = firm.getByLabel('Confirm exact work email');
      await input.fill(email);
      await input.press('Tab');
      await page.keyboard.press('Space');
      await page.keyboard.press('Tab');
      const button = firm.getByRole('button', { name });
      await t.test('operator-panel / button focus for ' + name, async () => assert.ok(await button.evaluate((node: HTMLElement) => node === document.activeElement)));
      await page.keyboard.press('Enter');
    };
    return { page, firm, confirm, status: page.getByRole('status'), close: () => browser.close() };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

type Assignment = Awaited<ReturnType<typeof openAssignment>>;

async function checkPresentation(t: TestContext, { firm, page }: Assignment) {
  await firm.getByText('Case+Admin@example.test').waitFor();
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  const primary = firm.getByRole('button');
  for (const { colorScheme, label, normal, hover } of [
    { colorScheme: 'light', label: 'rgb(255, 255, 255)', normal: 'rgb(90, 85, 214)', hover: 'rgb(78, 73, 197)' },
    { colorScheme: 'dark', label: 'rgb(23, 23, 27)', normal: 'rgb(150, 146, 245)', hover: 'rgb(171, 168, 250)' },
  ] as const) {
    await page.emulateMedia({ colorScheme });
    await page.mouse.move(0, 0);
    const colors = () => primary.evaluate((node: HTMLElement) =>
      [getComputedStyle(node).backgroundColor, getComputedStyle(node).color]);
    await t.test('operator-panel / normal colors ' + colorScheme, async () => assert.deepEqual(await colors(), [normal, label]));
    await primary.hover();
    await t.test('operator-panel / hover colors ' + colorScheme, async () => assert.deepEqual(await colors(), [hover, label]));
  }
  await page.emulateMedia({ forcedColors: 'active' });
  await t.test('operator-panel / panel fits viewport', async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)));
}

async function checkInterruptedRead(t: TestContext, { page, firm, status }: Assignment) {
  const endpoint = '**/internal/api/onboarding';
  let reads = 0;
  const count = (request: { url(): string }) => {
    if (new URL(request.url()).pathname === '/internal/api/onboarding') reads++;
  };
  page.on('request', count);
  try {
    await page.route(endpoint, (route: { abort(): Promise<void> }) => route.abort(), { times: 1 });
    await page.clock.runFor(30000);
    await status.filter({ hasText: 'Access or status unavailable' }).waitFor();
    await t.test('operator-panel / failed read clears stale delivery', async () => assert.equal(await firm.count(), 0));
    // Five polling intervals, still within the test assignment's validity.
    await page.clock.runFor(150000);
    await t.test('operator-panel / interrupted read stops polling', () => assert.equal(reads, 1));
    await page.getByRole('button', { name: 'Check status' }).press('Enter');
    await status.filter({ hasText: 'Invitation accepted for delivery' }).waitFor();
    await t.test('operator-panel / deliberate retry reads once', () => assert.equal(reads, 2));
    await Promise.all([page.waitForResponse(endpoint), page.clock.runFor(30000)]);
    await t.test('operator-panel / successful retry restores polling', () => assert.equal(reads, 3));
  } finally {
    page.off('request', count);
  }
}

async function confirmDelivery(t: TestContext, setup: InitialInvitations, request: PanelRequest,
  assignment: Assignment, deliveries: Dispatch[]) {
  const { confirm, page, firm, status } = assignment;
  const { item } = request;
  await confirm('Create firm and invite administrator', item.email);
  await firm.getByText(/Delivery unconfirmed/).waitFor();
  await status.filter({ hasText: 'Delivery unconfirmed' }).waitFor();
  assert.equal(deliveries.length, 1, 'operator-panel / delivery before confirmation');
  assert.ok(await observeInitial(setup.observer, { attempt: deliveries[0].attempt, verdict: 'accepted' }));
  await page.clock.runFor(30000);
  await status.filter({ hasText: 'Invitation accepted for delivery' }).waitFor();
  await checkInterruptedRead(t, assignment);
  await page.reload();
  await firm.getByText(/Support reference/).waitFor();
  assert.equal(deliveries.length, 1, 'operator-panel / one initial send');
  const old = deliveries[0];
  await t.test('operator-panel / approved mailbox', () => assert.equal((old.address) === item.email, true));
  return old;
}

async function correctAddress(t: TestContext, db: Pool, setup: InitialInvitations, request: PanelRequest,
  { confirm, page, firm }: Assignment, partner: string, deliveries: Dispatch[], old: Dispatch) {
  const { approve, verify } = setup;
  const { post, cookie } = request;
  const change = await approve('Corrected@example.test', partner, old.invitation);
  await verify(change.approval, 'River CPA');
  await page.getByRole('button', { name: 'Check status' }).press('Enter');
  await firm.getByText('Corrected@example.test').waitFor();
  await confirm('Cancel and reissue invitation', 'Corrected@example.test');
  await firm.getByText('Invitation accepted for delivery').waitFor();
  assert.equal(deliveries.length, 2, 'operator-panel / one correction');
  await t.test('operator-panel / stable firm', () => assert.equal(deliveries[1].firm, old.firm));
  await t.test('operator-panel / corrected mailbox', () => assert.equal((deliveries[1].address) === 'Corrected@example.test', true));
  await t.test('operator-panel / stale command denied', async () => assert.equal((await post(cookie)).status, 403));
  await t.test('operator-panel / old invitation cancelled', async () => assert.equal((await db.query('SELECT FROM firm_access.invitations WHERE id=$1 AND cancelled_at IS NOT NULL', [old.invitation])).rowCount, 1));
  await t.test('operator-panel / no membership', async () => assert.equal((await db.query('SELECT FROM firm_access.memberships WHERE organization_id=$1', [old.firm])).rowCount, 0));
  await t.test('operator-panel / two protected receipts', async () => assert.equal((await db.query(`SELECT FROM protected_audit.events WHERE organization_id=$1
    AND outcome IN ('created','replaced') AND reason='initial_administrator_onboarding'`, [old.firm])).rowCount, 2));
}

async function checkExpiredAssignment(t: TestContext, db: Pool, { panel }: PanelRequest,
  { page, firm, status }: Assignment) {
  const now = await page.evaluate(() => Date.now());
  await db.query('UPDATE firm_access.operator_sessions SET expires_at=$1 WHERE digest=$2',
    [new Date(now + 35000), panel.digest]);
  await page.reload();
  await firm.getByText('Invitation accepted for delivery').waitFor();
  const held = Promise.withResolvers<void>();
  const received = Promise.withResolvers<void>();
  type Poll = { fetch(): Promise<unknown>; fulfill(options: { response: unknown }): Promise<void> };
  // Let the read succeed, expire the assignment, then release the stale response.
  await page.route('**/internal/api/onboarding', async (route: Poll) => {
    const response = await route.fetch();
    received.resolve();
    await held.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  const timeout = setTimeout(() => received.reject(new Error('operator-panel / waiting for held poll')), 8000);
  try {
    await Promise.all([page.clock.runFor(30000), received.promise]);
    await page.clock.runFor(6000);
    await firm.waitFor({ state: 'detached' });
  } finally {
    clearTimeout(timeout);
    held.resolve();
  }
  await status.filter({ hasText: 'No current assignments' }).waitFor();
  await t.test('operator-panel / expired assignment stays hidden', async () => assert.equal(await firm.count(), 0));
}

async function checkPanel(t: TestContext, db: Pool, setup: InitialInvitations) {
  const { approve, verify, operator, observer, actor } = setup;
  // Polling advances the browser clock by four minutes. Start this journey
  // with its own five-minute session, independent of earlier suite runtime.
  await db.query('UPDATE firm_access.operator_sessions SET revoked_at=now() WHERE digest=$1', [setup.panel.digest]);
  const panel = await operatorFixture(db, operator, observer, actor);
  const first = await approve('Case+Admin@example.test');
  await verify(first.approval, 'River CPA');
  const deliveries: Dispatch[] = [];
  await panel.run(async offer => {
    deliveries.push(offer);
    return deliveries.length === 1 ? null : { attempt: offer.attempt, verdict: 'accepted' };
  }, async origin => {
    const request = await panelRequest(origin, panel);
    await checkRoot(t, request);
    await checkDenials(t, request, deliveries);
    if (process.env.INVITE_BROWSER) {
      const assignment = await openAssignment(t, request, process.env.INVITE_BROWSER);
      try {
        await checkPresentation(t, assignment);
        const initial = await confirmDelivery(t, setup, request, assignment, deliveries);
        await correctAddress(t, db, setup, request, assignment, first.partner, deliveries, initial);
        await checkExpiredAssignment(t, db, request, assignment);
      } finally {
        await assignment.close();
      }
    }
    const { post, cookie, api, signed } = request;
    await db.query('UPDATE firm_access.operator_sessions SET revoked_at=now() WHERE digest=$1', [panel.digest]);
    await t.test('operator root / a revoked session returns to sign-in', async () => {
      const result = await fetch(origin, { headers: { ...signed, cookie }, redirect: 'manual' });
      assert.equal(result.headers.get('location'), '/internal/sign-in');
    });
    await t.test('operator-panel / revoked write denied', async () => assert.equal((await post(cookie)).status, 403));
    await t.test('operator-panel / revoked read denied', async () => assert.equal((await fetch(api, { headers: { cookie, ...signed } })).status, 403));
  });
}

export { checkOperatorPrivileges, checkPanel };
