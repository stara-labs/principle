import type { TestContext } from 'node:test';
import { generateKeyPair, SignJWT } from 'jose';
import { principal } from '../../../apps/operator/server/service.ts';
import { deliveryAccess, loadPrivilegeChecks, operatorAccess } from '../../../apps/operator/server/database/operator.repository.ts';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { createOperatorServer, type Host, type Sender } from '../../../apps/operator/server/operator-panel.ts';
import { sessionDigest } from '../../../apps/api/src/request-guard.ts';

async function operatorFixture(t: TestContext, db: Pool, operator: Pool, observer: Pool, actor: string) {
  const token = randomBytes(32).toString('base64url');
  const digest = sessionDigest(token)!;
  const keys = await generateKeyPair('ES256');
  const subject = 'accounts.google.com:123456789012345';
  const email = 'operator@example.test';
  const { verifyPrincipal, verifyObserver } = await loadPrivilegeChecks();
  const check = () => verifyPrincipal(operator, actor, email);
  // Restore the exact grants before the next case, even on an unexpected result.
  await check();
  await t.test('operator startup rejects another email', () =>
    assert.rejects(verifyPrincipal(operator, actor, 'other@example.test'), /configuration unavailable/));
  await db.query('CREATE ROLE panel_group NOLOGIN');
  try {
    for (const [reason, change, restore] of [
      ['queue missing', 'REVOKE EXECUTE ON FUNCTION firm_access.operator_queue(bytea) FROM initial_operator',
        'GRANT EXECUTE ON FUNCTION firm_access.operator_queue(bytea) TO initial_operator'],
      ['issue missing', 'REVOKE EXECUTE ON FUNCTION firm_access.panel_issue(bytea,uuid,uuid,text,text) FROM initial_operator',
        'GRANT EXECUTE ON FUNCTION firm_access.panel_issue(bytea,uuid,uuid,text,text) TO initial_operator'],
      ['session column access', 'GRANT SELECT(actor_id) ON firm_access.operator_sessions TO initial_operator',
        'REVOKE SELECT(actor_id) ON firm_access.operator_sessions FROM initial_operator'],
      ['table access', 'GRANT DELETE ON firm_access.operator_sessions TO initial_operator',
        'REVOKE DELETE ON firm_access.operator_sessions FROM initial_operator'],
      ['role membership', 'GRANT panel_group TO initial_operator', 'REVOKE panel_group FROM initial_operator'],
      ['elevated login', 'ALTER ROLE initial_operator CREATEDB', 'ALTER ROLE initial_operator NOCREATEDB'],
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
  const audience = '/projects/819610010044/global/backendServices/123456';
  const config = { audience, operators: [{ subject, actor, email, user: 'initial_operator', password: '' }],
    observerPassword: '', database: '', instance: '', project: '', delivery: '', origin: '' };
  const sign = (sub: string, aud = audience, address = email) => new SignJWT({ email: address })
    .setProtectedHeader({ alg: 'ES256' }).setSubject(sub).setIssuedAt().setExpirationTime('5m')
    .setIssuer('https://cloud.google.com/iap').setAudience(aud).sign(keys.privateKey);
  const assertion = await sign(subject);
  const signed = { 'x-goog-iap-jwt-assertion': assertion };
  const deniedIdentities = [await sign('accounts.google.com:987654321098765'), await sign(subject, 'other'),
    await sign(subject, audience, 'other@example.test')];
  const withoutMfa = randomBytes(32).toString('base64url');
  const local = globalThis.fetch;
  const cookie = '__Host-operator=' + token;
  await db.query(`INSERT INTO firm_access.operator_sessions(digest,actor_id,mfa_at,expires_at)
    VALUES ($1,$2,now(),now()+interval '5 minutes')`, [digest, actor]);
  async function run<T>(send: Sender, action: (origin: string) => Promise<T>) {
    const host: Host = {
      origin: '', webRoot: process.env.OPERATOR_WEB_ROOT ?? fileURLToPath(new URL('../../../apps/operator/web/dist/', import.meta.url)),
      resolve: (_digest, jwt) => principal(config, new Map([[subject, operatorAccess(operator)]]), jwt, async () => keys.publicKey),
      observer: deliveryAccess(observer), send, denied() {},
    };
    const server = createOperatorServer(host);
    server.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      host.origin = 'http://127.0.0.1:' + address.port;
      return await action(host.origin);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  }
  const path = '/internal/api/onboarding';
  const submit = (id: string, send: Sender) => run(send, async origin => {
    const { rows } = await operator.query('SELECT approval FROM firm_access.operator_queue($1)', [digest]);
    const queue = await (await local(origin + path, { headers: { cookie, ...signed } })).json();
    const item = queue[rows.findIndex(row => row.approval === id)];
    if (!item) return null;
    const reply = await local(origin + path, { method: 'POST', headers: { cookie, ...signed, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ key: item.key, email: item.email, confirm: item.replacement ? 'replace' : 'issue',
        reason: 'initial_administrator_onboarding' }) });
    if (reply.status !== 200) return null;
    const receipt = await reply.json();
    return { ...receipt, expiresAt: new Date(receipt.expiresAt) };
  });
  return { run, submit, token, digest, signed, deniedIdentities, withoutMfa };
}

async function observeInitial(observer: Pool, observation: { attempt: string; verdict: string }) {
  return (await observer.query('SELECT firm_access.observe_initial($1,$2) AS observed',
    [observation.attempt, observation.verdict])).rows[0].observed;
}


async function checkPanel(t: TestContext, db: Pool, setup: Awaited<ReturnType<typeof import('./initial-invitation.ts').checkInitialInvitation>>) {
  const { approve, verify, panel } = setup;
  const first = await approve('Case+Admin@example.test');
  await verify(first.approval, 'River CPA');
  const deliveries: import('../../../apps/operator/server/operator-panel.ts').Dispatch[] = [];
  await panel.run(async offer => {
    deliveries.push(offer);
    return deliveries.length === 1 ? null : { attempt: offer.attempt, verdict: 'accepted' };
  }, async origin => {
    const { signed } = panel;
    const path = origin + '/internal/onboarding';
    const api = origin + '/internal/api/onboarding';
    const cookie = '__Host-operator=' + panel.token;
    const list = async () => (await fetch(api, { headers: { cookie, ...signed } })).json();
    const assignment = async () => (await list()).find((item: { organization: string }) => item.organization === 'River CPA');
    const item = await assignment();
    const body = { key: item.key, email: item.email, confirm: 'issue', reason: 'initial_administrator_onboarding' };
    const post = (session: string, command = body, source = origin) => fetch(api, {
      method: 'POST', headers: { ...signed, cookie: session, origin: source, 'content-type': 'application/json' },
      body: JSON.stringify(command),
    });
    for (const [index, jwt] of ['', ...panel.deniedIdentities].entries()) {
      const headers = { cookie, 'x-goog-iap-jwt-assertion': jwt };
      await t.test('operator-panel / identity denied at panel ' + index, async () => assert.equal((await fetch(path, { headers })).status, 403));
      await t.test('operator-panel / identity denied on submission ' + index, async () => assert.equal((await fetch(api, { method: 'POST', headers: { ...headers, origin, 'content-type': 'application/json' },
        body: JSON.stringify(body) })).status, 403));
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
    if (process.env.INVITE_BROWSER) {
      const { chromium } = await import(process.env.INVITE_BROWSER);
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
        await page.goto(path);
        await page.getByText('Staging · Synthetic delivery only').waitFor();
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
        await firm.getByText('Case+Admin@example.test').waitFor();
        await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        const primary = firm.getByRole('button');
        for (const colorScheme of ['light', 'dark']) {
          await page.emulateMedia({ colorScheme });
          await page.mouse.move(0, 0);
          const colors = () => primary.evaluate((node: HTMLElement) =>
            [getComputedStyle(node).backgroundColor, getComputedStyle(node).color]);
          const light = colorScheme === 'light';
          const label = light ? 'rgb(255, 255, 255)' : 'rgb(23, 23, 27)';
          await t.test('operator-panel / normal colors ' + colorScheme, async () => assert.deepEqual(await colors(), [light ? 'rgb(90, 85, 214)' : 'rgb(150, 146, 245)', label]));
          await primary.hover();
          await t.test('operator-panel / hover colors ' + colorScheme, async () => assert.deepEqual(await colors(), [light ? 'rgb(78, 73, 197)' : 'rgb(171, 168, 250)', label]));
        }
        await page.emulateMedia({ forcedColors: 'active' });
        await t.test('operator-panel / panel fits viewport', async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)));
        await confirm('Create firm and invite administrator', item.email);
        await firm.getByText(/Delivery unconfirmed/).waitFor();
        const status = page.getByRole('status');
        await status.filter({ hasText: 'Delivery unconfirmed' }).waitFor();
        assert.equal(deliveries.length, 1, 'operator-panel / delivery before confirmation');
        assert.ok(await observeInitial(setup.observer, { attempt: deliveries[0].attempt, verdict: 'accepted' }));
        await page.clock.runFor(30000);
        await status.filter({ hasText: 'Accepted for test delivery' }).waitFor();
        await page.route('**/internal/api/onboarding', (route: { abort(): Promise<void> }) => route.abort(), { times: 1 });
        await page.clock.runFor(30000);
        await status.filter({ hasText: 'Access or status unavailable' }).waitFor();
        await page.clock.runFor(30000);
        await status.filter({ hasText: 'Accepted for test delivery' }).waitFor();
        await page.reload();
        await firm.getByText(/Support reference/).waitFor();
        assert.equal(deliveries.length, 1, 'operator-panel / one initial send');
        const old = deliveries[0];
        await t.test('operator-panel / approved mailbox', () => assert.equal((old.address) === item.email, true));
        const change = await approve('Corrected@example.test', first.partner, old.invitation);
        await verify(change.approval, 'River CPA');
        await page.getByRole('button', { name: 'Check status' }).press('Enter');
        await firm.getByText('Corrected@example.test').waitFor();
        await confirm('Cancel and reissue invitation', 'Corrected@example.test');
        await firm.getByText('Accepted for test delivery').waitFor();
        assert.equal(deliveries.length, 2, 'operator-panel / one correction');
        await t.test('operator-panel / stable firm', () => assert.equal(deliveries[1].firm, old.firm));
        await t.test('operator-panel / corrected mailbox', () => assert.equal((deliveries[1].address) === 'Corrected@example.test', true));
        await t.test('operator-panel / stale command denied', async () => assert.equal((await post(cookie)).status, 403));
        await t.test('operator-panel / old invitation cancelled', async () => assert.equal((await db.query('SELECT FROM firm_access.invitations WHERE id=$1 AND cancelled_at IS NOT NULL', [old.invitation])).rowCount, 1));
        await t.test('operator-panel / no membership', async () => assert.equal((await db.query('SELECT FROM firm_access.memberships WHERE organization_id=$1', [old.firm])).rowCount, 0));
        await t.test('operator-panel / two protected receipts', async () => assert.equal((await db.query(`SELECT FROM protected_audit.events WHERE organization_id=$1
          AND outcome IN ('created','replaced') AND reason='initial_administrator_onboarding'`, [old.firm])).rowCount, 2));
        const now = await page.evaluate(() => Date.now());
        await db.query('UPDATE firm_access.operator_sessions SET expires_at=$1 WHERE digest=$2',
          [new Date(now + 35000), panel.digest]);
        await page.reload();
        await firm.getByText('Accepted for test delivery').waitFor();
        const held = Promise.withResolvers<void>();
        const received = Promise.withResolvers<void>();
        type Poll = { fetch(): Promise<unknown>; fulfill(options: { response: unknown }): Promise<void> };
        await page.route('**/internal/api/onboarding', async (route: Poll) => {
          const response = await route.fetch();
          received.resolve();
          await held.promise;
          await route.fulfill({ response });
        }, { times: 1 });
        await page.clock.runFor(30000);
        await received.promise;
        await page.clock.runFor(6000);
        await firm.waitFor({ state: 'detached' });
        held.resolve();
        await status.filter({ hasText: 'No current verified assignments' }).waitFor();
        await t.test('operator-panel / expired assignment stays hidden', async () => assert.equal(await firm.count(), 0));
      } finally { await browser.close(); }
    }
    await db.query('UPDATE firm_access.operator_sessions SET revoked_at=now() WHERE digest=$1', [panel.digest]);
    await t.test('operator-panel / revoked write denied', async () => assert.equal((await post(cookie)).status, 403));
    await t.test('operator-panel / revoked read denied', async () => assert.equal((await fetch(api, { headers: { cookie, ...signed } })).status, 403));
  });
}

export { operatorFixture, observeInitial, checkPanel };
