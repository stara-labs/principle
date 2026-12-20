import { createServer } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { onboarding } from '../../../apps/api/src/onboarding.ts';
import { sessionDigest } from '../../../apps/api/src/request-guard.ts';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mock } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SignJWT } from 'jose';
import type pg from 'pg';
import type { Invitations } from '../../../apps/api/src/invitations.ts';
import { loopback } from '../../../apps/api/src/server.ts';
import { observeInitial } from './operator-panel.ts';
import type { Dispatch } from '../../../apps/operator/server/operator-panel.ts';
import { certificate } from '../fixtures/identity/certificate.ts';
import type { checkInitialInvitation, Login } from './initial-invitation.ts';

async function reserveLoopback() {
  const reserve = createServer();
  try {
    reserve.listen(0, loopback);
    await once(reserve, 'listening');
    const address = reserve.address();
    assert.ok(address && typeof address === 'object', 'loopback reservation');
    return address;
  } finally {
    await reserve[Symbol.asyncDispose]();
  }
}

async function checkInitialActivation(t: TestContext, db: pg.Pool, login: Login, setup: Awaited<ReturnType<typeof checkInitialInvitation>>, staff: Invitations) {
  const home = await login('organization_reader');
  await db.query(`
    GRANT USAGE ON SCHEMA firm_access TO organization_reader;
    GRANT EXECUTE ON FUNCTION firm_access.organization_entry(bytea), firm_access.end_session(bytea,uuid),
      firm_access.session_time(bytea,uuid), firm_access.continue_session(bytea,uuid) TO organization_reader`);
  await assert.rejects(home.query('SELECT * FROM firm_access.sessions'), { code: '42501' });
  const service = await login('initial_verifier');
  await db.query(`
    GRANT USAGE ON SCHEMA firm_access TO initial_verifier;
    GRANT EXECUTE ON FUNCTION firm_access.initial_context(uuid,uuid),
      firm_access.initial_label(uuid,uuid),
      firm_access.sign_in(text,text,text,text,bigint,bigint,bytea),
      firm_access.activate(uuid,uuid,uuid,text,text,text,text,bigint,bytea) TO initial_verifier`);
  const { approve, verify, issue, observer, send, mail } = setup;
  const email = 'welcome@example.test';
  const project = 'example-project';
  async function invite(name: string, tenant: string, uncertain = false) {
    const { approval } = await approve(email);
    await verify(approval, name);
    const before = mail.length;
    const result = await issue(approval, uncertain ? async dispatch => { mail.push(dispatch); return null; } : send);
    assert.equal(result?.status, uncertain ? 'unknown' : 'accepted', 'issue / delivery status');
    assert.equal(mail.length, before + 1, 'issue / one new dispatch');
    const offer = mail.at(-1)!;
    assert.equal(offer.address === email, true, 'issue / exact mailbox');
    await db.query('INSERT INTO firm_access.identity_tenants VALUES ($1,$2,$3)', [offer.firm, project, tenant]);
    return offer;
  }
  const north = await invite('North Example', 'north');
  const south = await invite('South Example', 'south');
  const now = Math.floor(Date.now() / 1000);
  const { privateKey, cert } = certificate();
  const sign = (tenant: string, mfa = true, address = email, at = now - 5) => new SignJWT({
    iss: 'https://securetoken.google.com/' + project, aud: project, sub: 'same-subject',
    email: address, email_verified: true, auth_time: at, iat: Math.max(now, at), exp: Math.max(now, at) + 600,
    firebase: { tenant, sign_in_provider: 'password', sign_in_second_factor: mfa ? 'totp' : undefined },
  }).setProtectedHeader({ alg: 'RS256', kid: 'fixture' }).sign(privateKey);
  const local = globalThis.fetch;
  const events: string[] = [];
  let duringRead: (() => Promise<void>) | undefined;
  let disabled = false;
  const reserved = await reserveLoopback();
  const origin = 'http://' + loopback + ':' + reserved.port;
  const server = onboarding({
    webRoot: fileURLToPath(new URL('../../../apps/web/dist/', import.meta.url)), staff: { ...staff, origin },
    verifier: service, home, project, browserKey: 'public-test-key',
    accessToken: async () => 'fixture', signal: event => events.push(event),
  });
  const keys = mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    if (url.startsWith('https://identitytoolkit.googleapis.com/')) {
      await duringRead?.();
      const tenant = url.split('/')[7];
      if (!['north', 'south', 'closed', 'delayed', 'cancelled', 'before', 'after'].includes(tenant) || url !==
          'https://identitytoolkit.googleapis.com/v1/projects/example-project/tenants/' + tenant + '/accounts:lookup' ||
          options?.method !== 'POST' || new Headers(options.headers).get('authorization') !== 'Bearer fixture' ||
          options.body !== JSON.stringify({ localId: ['same-subject'] })) return new Response(null, { status: 403 });
      return Response.json({ users: [{ localId: 'same-subject', tenantId: tenant, email, disabled,
        emailVerified: true, validSince: String(now - 60) }] });
    }
    assert.equal(url === 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com', true, 'certificate request destination');
    return Response.json({ fixture: cert });
  });
  try {
    server.listen(reserved.port, loopback);
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object', 'activation listener bound');
    assert.equal(address.port, reserved.port, 'listener origin fixed at startup');
    const post = (offer: Dispatch, token: string, path = 'activation') => local(origin + '/api/initial/' + path, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ token, invitation: offer.invitation, firm: offer.firm }),
    });
    const valid = await sign('north');
    const denied = async (reason: string, offer: Dispatch, token: string) => {
      const result = await post(offer, token);
      assert.equal(result.status, 403, reason + ' / neutral denial');
      await t.test(reason + ' / no session cookie', () => assert.equal(result.headers.has('set-cookie'), false));
      await t.test(reason + ' / empty response', async () => assert.equal(await result.text(), ''));
    };
    await denied('incomplete MFA', north, await sign('north', false));
    await denied('other recipient', north, await sign('north', true, 'other@example.test'));
    await denied('other tenant', south, valid);
    const closed = await invite('Closed Example', 'closed');
    const closedToken = await sign('closed');
    await db.query('UPDATE firm_access.organizations SET active=false WHERE id=$1', [closed.firm]);
    await denied('inactive firm', closed, closedToken);
    await db.query('UPDATE firm_access.organizations SET active=true WHERE id=$1', [closed.firm]);
    await db.query(`UPDATE firm_access.invitations SET issued_at=now()-interval '11 minutes',
      expires_at=now()-interval '1 minute' WHERE id=$1`, [closed.invitation]);
    await denied('expired', closed, closedToken);
    const cancelled = await invite('Cancelled Example', 'cancelled');
    await db.query('UPDATE firm_access.invitations SET cancelled_at=now() WHERE id=$1', [cancelled.invitation]);
    await denied('cancelled', cancelled, await sign('cancelled'));
    const delayed = await invite('Delayed Example', 'delayed', true);
    let reads = 0;
    let observed = false;
    duringRead = async () => {
      if (++reads === 2) observed = await observeInitial(observer, { attempt: delayed.attempt, verdict: 'failed' });
    };
    await denied('late delivery failure', delayed, await sign('delayed'));
    duringRead = undefined;
    assert.ok(observed, 'delivery failure recorded during verification');
    const pending = await db.query('SELECT FROM firm_access.invitations WHERE id=$1 AND consumed_at IS NULL', [delayed.invitation]);
    await t.test('late delivery failure / invitation remains unused', () => assert.equal(pending.rowCount, 1));
    disabled = true;
    await denied('disabled account', north, valid);
    disabled = false;
    const preview = await post(north, valid, 'verification');
    await t.test('preview / no cookie', () => assert.equal(preview.headers.has('set-cookie'), false));
    await t.test('preview / exact firm label', async () => assert.deepEqual(await preview.json(), { name: 'North Example' }));
    assert.equal((await db.query('SELECT FROM firm_access.sessions')).rowCount, 0, 'preview must precede session creation');
    const race = await Promise.all([post(north, valid), post(north, valid)]);
    assert.deepEqual(race.map(result => result.status).sort(), [204, 403], 'activation race / one winner');
    for (const reply of race) {
      assert.equal(reply.headers.has('set-cookie'), reply.status === 204, 'activation race / cookie only for winner');
      await t.test('activation race / empty ' + reply.status + ' response', async () => assert.equal(await reply.text(), ''));
    }
    await denied('replay', north, valid);

    const handle = race.find(reply => reply.status === 204)!.headers.get('set-cookie')!.split(';')[0];
    const access = (action: string, member = '', cookie = handle, source = origin) =>
      local(origin + '/api/organization/' + action, {
        method: 'POST', headers: { origin: source, cookie, 'content-type': 'application/json', ...(member ? { 'x-principle-member': member } : {}) },
      });
    for (const [name, header] of [['malformed', '__Host-principle=bad'], ['duplicate', handle + '; ' + handle]]) {
      await t.test('logout / ' + name + ' credential denied', async () => assert.equal((await access('logout', '', header)).status, 403));
    }
    await t.test('organization / missing session denied', async () => assert.equal((await access('entry', '', '')).status, 403));
    await t.test('organization / foreign origin denied', async () => assert.equal((await access('entry', '', handle, 'https://other.example.test')).status, 403));
    await db.query('ALTER TABLE protected_audit.events RENAME TO unavailable_entry');
    try {
      assert.equal((await access('entry')).status, 503, 'entry requires protected audit');
    } finally {
      await db.query('ALTER TABLE protected_audit.unavailable_entry RENAME TO events');
    }
    const entry = await access('entry');
    assert.equal(entry.status, 200, 'organization / authorized entry before member lookup');
    await t.test('organization / private response', () => assert.equal(entry.headers.get('cache-control'), 'private, no-store'));
    const { member, ...view } = await entry.json();
    const binding = await db.query(`SELECT FROM firm_access.sessions
      WHERE organization_id=$1 AND membership_id::text=$2 AND token_hash=$3`,
      [north.firm, member, sessionDigest(handle.split('=')[1])]);
    assert.equal(binding.rowCount, 1, 'organization / member belongs to the activated firm and session');
    await t.test('organization / exact firm and role', () => assert.deepEqual(view, { name: 'North Example', firm: north.firm, role: 'administrator' }));
    await t.test('organization / foreign logout denied', async () => assert.equal((await access('logout', south.firm)).status, 403));
    await t.test('organization / own clock available', async () => assert.equal((await access('time', member)).status, 200));
    await t.test('organization / one protected entry', async () => assert.equal((await db.query(`SELECT FROM protected_audit.events
      WHERE organization_id=$1 AND actor_id=$2 AND outcome='entered'`, [north.firm, member])).rowCount, 1));

    const proof = await sign('south');
    let southCookie = '';
    if (process.env.INVITE_BROWSER) {
      const { chromium } = await import(process.env.INVITE_BROWSER);
      const browser = await chromium.launch();
      try {
        const context = await browser.newContext({ viewport: { width: 320, height: 720 } });
        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        let tenant = 'south';
        let challenge = proof;
        let passwords = 0;
        const calls: string[] = [];
        await context.route('https://identitytoolkit.googleapis.com/**', async (route: {
          request(): { url(): string; headers(): Record<string, string>; method(): string; postDataJSON(): Record<string, unknown> };
          fulfill(reply: { json: object; status?: number }): Promise<void>;
        }) => {
          const req = route.request();
          const op = new URL(req.url()).pathname.split('/').at(-1)!;
          calls.push(op);
          const expected: Record<string, object> = {
            'accounts:signInWithPassword': { email, password: 'synthetic-only', returnSecureToken: true },
            'mfaEnrollment:start': { idToken: 'password-stage', totpEnrollmentInfo: {} },
            'mfaEnrollment:finalize': { idToken: 'password-stage', totpVerificationInfo: { sessionInfo: 'setup', verificationCode: '000000' } },
            'mfaSignIn:finalize': { mfaPendingCredential: 'challenge', mfaEnrollmentId: 'factor', totpVerificationInfo: { verificationCode: '000000' } },
          };
          const version = op === 'accounts:signInWithPassword' ? 'v1' : 'v2/accounts';
          if (req.method() !== 'POST' || req.headers().referer !== origin + '/' ||
              req.url() !== 'https://identitytoolkit.googleapis.com/' + version + '/' + op + '?key=public-test-key' ||
              !isDeepStrictEqual(req.postDataJSON(), { tenantId: tenant, ...expected[op] })) {
            calls.push('invalid request');
            return route.fulfill({ status: 403, json: {} });
          }
          if (op === 'accounts:signInWithPassword') {
            if (++passwords === 1) return route.fulfill({ status: 503, json: {} });
            if (passwords === 2) return route.fulfill({ status: 400, json: {} });
            if (passwords <= 4) return route.fulfill({ json: { idToken: 'password-stage' } });
            return route.fulfill({ json: { mfaPendingCredential: 'challenge', mfaInfo: [{ totpInfo: {}, mfaEnrollmentId: 'factor' }] } });
          }
          if (op === 'mfaEnrollment:start' && passwords === 3) return route.fulfill({ status: 400, json: {} });
          if (op === 'mfaEnrollment:start') return route.fulfill({ json: { totpSessionInfo: { sessionInfo: 'setup', sharedSecretKey: 'EXAMPLE' } } });
          if (op === 'mfaEnrollment:finalize') return route.fulfill({ json: {} });
          if (op === 'mfaSignIn:finalize') return route.fulfill({ json: { idToken: challenge } });
          await route.fulfill({ status: 403, json: {} });
        });
        await page.goto(origin + '/activate#invalid');
        await page.locator('h1:focus').filter({ hasText: 'This invitation can’t be used' }).waitFor();
        await page.getByText(/Don’t forward the link/).waitFor();
        await page.goto(origin + '/activate#' + south.firm + '/' + south.invitation + '/south');
        const button = (name: string) => page.getByRole('button', { name, exact: true });
        await button('Verify work email').press('Enter');
        async function password() {
          await page.getByLabel('Work email').fill(email);
          await page.getByLabel('Password').fill('synthetic-only');
          await button('Sign in').press('Enter');
        }
        async function code() {
          await page.getByLabel('Six-digit code').fill('000000');
          await button('Verify code').press('Enter');
        }
        const capture = async (name: string) => {
          if (!process.env.ONBOARDING_CAPTURES) return;
          for (const width of [1280, 320]) {
            await page.setViewportSize({ width, height: 720 });
            await page.evaluate(() => document.fonts.ready.then(() => true));
            await page.screenshot({ path: process.env.ONBOARDING_CAPTURES + '/' + name + '-' + width + '.jpg', quality: 88 });
          }
        };
        await page.getByLabel('Password').waitFor();
        await capture('signin-light');
        for (const name of ['Work email', 'Password']) {
          await t.test('activation / ' + name + ' field height', async () =>
            assert.equal(await page.getByLabel(name).evaluate((el: HTMLElement) => el.offsetHeight), 32));
        }
        await t.test('activation / compact submit height', async () =>
          assert.equal(await button('Sign in').evaluate((el: HTMLElement) => el.offsetHeight), 28));
        const passwordField = page.getByLabel('Password');
        await passwordField.hover();
        await t.test('activation / strong input hover', async () =>
          assert.equal(await passwordField.evaluate((el: HTMLElement) => getComputedStyle(el).borderTopColor), 'rgb(23, 23, 27)'));
        await page.mouse.move(0, 0);
        for (const title of ['Sign-in is temporarily unavailable', 'We couldn’t verify access']) {
          await password();
          await page.getByRole('heading', { name: title }).waitFor();
          await button('Back to sign-in').press('Enter');
          await button('Verify work email').press('Enter');
        }
        await password();
        await page.getByText('Authenticator setup didn’t finish').waitFor();
        await t.test('activation / fragment removed', () => assert.equal(page.url() === origin + '/activate', true));
        await button('Back to sign-in').press('Enter');
        await button('Verify work email').press('Enter');
        await password();
        await page.getByText('Set up your authenticator').waitFor();
        await code();
        await page.getByText(/Authenticator added/).waitFor();
        await t.test('activation / enrollment grants no session', async () => assert.equal((await page.context().cookies()).length, 0));
        await password();
        await page.getByText('Enter your authenticator code').waitFor();
        await page.emulateMedia({ colorScheme: 'dark' });
        await capture('challenge-dark');
        await t.test('activation / code field height', async () =>
          assert.equal(await page.getByLabel('Six-digit code').evaluate((el: HTMLElement) => el.offsetHeight), 32));
        await code();
        await t.test('activation / separate enrollment and sign-in', () => assert.deepEqual(calls, [
          'accounts:signInWithPassword', 'accounts:signInWithPassword',
          'accounts:signInWithPassword', 'mfaEnrollment:start', 'accounts:signInWithPassword', 'mfaEnrollment:start',
          'mfaEnrollment:finalize', 'accounts:signInWithPassword', 'mfaSignIn:finalize',
        ]));
        await page.getByRole('heading', { name: 'Join South Example as Organization Administrator?' }).waitFor();
        assert.equal((await page.context().cookies()).length, 0, 'no session before acceptance');
        await button('Accept invitation').press('Enter');
        await page.locator('h1:focus').filter({ hasText: 'South Example' }).waitFor();
        await t.test('organization / organization URL', () => assert.ok(page.url() === origin + '/organization'));
        await page.getByText('Organization Administrator', { exact: true }).waitFor();
        await page.getByText(/Use synthetic data only/).waitFor();
        await t.test('organization / other firm hidden', async () => assert.equal(await page.getByText('North Example').count(), 0));
        const cookies = await page.context().cookies();
        assert.equal(cookies.length, 1, 'activation / exactly one session cookie');
        const cookie = cookies[0];
        await t.test('cookie / host prefix', () => assert.equal(cookie.name, '__Host-principle'));
        await t.test('cookie / HTTP only', () => assert.equal(cookie.httpOnly, true));
        await t.test('cookie / secure', () => assert.equal(cookie.secure, true));
        await t.test('cookie / same site', () => assert.equal(cookie.sameSite, 'Strict'));
        await t.test('cookie / root path', () => assert.equal(cookie.path, '/'));
        await page.locator('summary').press('Enter');
        await page.getByText(/Lost access/).waitFor();
        await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        await t.test('organization / fits at double text size', async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)));
        await page.emulateMedia({ forcedColors: 'active' });
        await button('Invite a Firm Member').press('Enter');
        await page.getByLabel('Work email', { exact: true }).fill('team@example.test');
        await button('Send invitation').press('Enter');
        await page.getByText('team@example.test', { exact: true }).waitFor();
        await t.test('organization / one same-firm invitation', async () => assert.equal((await db.query(`SELECT FROM firm_access.staff_invitations
          WHERE organization_id=$1 AND work_email='team@example.test'`, [south.firm])).rowCount, 1));

        // A committed response may be lost. Closing and reopening the
        // panel must keep the original action until explicit resolution.
        type LostReply = {
          request(): { method(): string };
          fallback(): Promise<void>;
          fetch(): Promise<{ status(): number }>;
          abort(): Promise<void>;
        };
        const lost = async (route: LostReply) => {
          if (route.request().method() !== 'POST') return route.fallback();
          const response = await route.fetch();
          committed = response.status();
          await route.abort();
        };
        let committed = 0;
        const endpoint = '**/api/admin/invitations';
        await page.route(endpoint, lost);
        await page.locator('fieldset:enabled').waitFor();
        const failed = page.waitForEvent('requestfailed', {
          predicate: (request: { method(): string; url(): string }) =>
            request.method() === 'POST' && request.url() === origin + '/api/admin/invitations',
        });
        await Promise.all([failed, button('Resend').click()]);
        await page.unroute(endpoint, lost);
        assert.equal(committed, 200, 'organization / resend committed before lost reply');
        await button('Retry resend').waitFor();
        await button('Back to organization').press('Enter');
        await page.getByText(/Reopen invitations/).waitFor();
        await button('Invite a Firm Member').press('Enter');
        await button('Retry resend').press('Enter');
        await page.locator('fieldset:enabled').waitFor();
        await button('Back to organization').press('Enter');
        await t.test('organization / no standalone invitation route', async () => assert.equal((await context.request.get(origin + '/admin/invitations')).status(), 404));
        const away = await context.newPage();
        await away.goto(origin + '/organization');
        await away.getByText('South Example').waitFor();
        await away.goto(origin + '/activate');
        const second = await context.newPage();
        await second.goto(origin + '/organization');
        await second.getByText('South Example').waitFor();
        await second.getByRole('button', { name: 'Invite a Firm Member' }).press('Enter');
        await second.getByText('team@example.test', { exact: true }).waitFor();
        await button('Sign out').press('Enter');
        await page.getByText('You signed out').waitFor();
        await second.getByText('We couldn’t verify access').waitFor({ timeout: 5000 });
        await t.test('organization / second tab clears address', async () => assert.equal(await second.getByText('team@example.test', { exact: true }).count(), 0));
        await t.test('organization / logout clears cookies', async () => assert.equal((await page.context().cookies()).length, 0));
        await t.test('organization / old cookie denied', async () => assert.equal((await access('entry', '', cookie.name + '=' + cookie.value)).status, 403));
        await away.goBack();
        await away.getByText('We couldn’t verify access').waitFor({ timeout: 5000 });
        await t.test('organization / away tab clears firm', async () => assert.equal(await away.getByText('South Example').count(), 0));
        await page.reload();
        await page.getByText('We couldn’t verify access').waitFor();
        await t.test('organization / home clears firm', async () => assert.equal(await page.getByText('South Example').count(), 0));
        await page.emulateMedia({ forcedColors: 'none', colorScheme: 'light' });
        const accessibility = await context.newCDPSession(page);
        async function described(name: string, instruction: string) {
          const { nodes } = await accessibility.send('Accessibility.getFullAXTree');
          return nodes.some((node: { name?: { value: string }; description?: { value: string } }) =>
            node.name?.value === name && node.description?.value?.includes(instruction));
        }
        for (const committed of [false, true]) {
          const start = calls.length;
          tenant = committed ? 'after' : 'before';
          const label = committed ? 'Harbor Example' : 'River Example';
          const offer = await invite(label, tenant);
          challenge = await sign(tenant);
          const prefix = 'activation interruption / ' + tenant + ' commit / ';
          await page.goto(origin + '/activate#' + offer.firm + '/' + offer.invitation + '/' + tenant);
          await button('Verify work email').press('Enter');
          await password();
          await code();
          await page.getByRole('heading', { name: 'Join ' + label + ' as Organization Administrator?' }).waitFor();
          let submissions = 0;
          let orphan = '';
          let status = 0;
          const target = '**/api/initial/activation';
          await page.route(target, async (route: { request(): { postData(): string }; abort(): Promise<void> }) => {
            submissions++;
            // Send through the real handler without letting Chromium receive the reply or cookie.
            const response = await local(origin + '/api/initial/activation', {
              method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: route.request().postData(),
            });
            status = response.status;
            orphan = response.headers.get('set-cookie')?.split(';')[0] ?? '';
            await route.abort();
          });
          // Interrupt the protected writer for one transaction. No durable success may escape it.
          if (!committed) await db.query('ALTER TABLE protected_audit.events RENAME TO unavailable_acceptance');
          try {
            await button('Accept invitation').press('Enter');
            await page.getByText('We couldn’t confirm setup').waitFor();
            assert.equal(status, committed ? 204 : 403, prefix + 'server outcome before reply loss');
          } finally {
            if (!committed) await db.query('ALTER TABLE protected_audit.unavailable_acceptance RENAME TO events');
          }
          await t.test(prefix + 'recovery guidance', async () => assert.ok(await described('We couldn’t confirm setup', 'Don’t accept the invitation again')));
          await t.test(prefix + 'no browser credential', async () => assert.equal((await context.cookies()).length, 0));
          await t.test(prefix + 'operational event', () => assert.equal(events.at(-1),
            committed ? 'activation.committed' : 'activation.unconfirmed'));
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
            assert.ok(orphan, prefix + 'committed cookie intercepted');
            // A post-commit authentication must be later than the lost session, even at second precision.
            await db.query('SELECT pg_sleep(1.1)');
          }
          challenge = await sign(tenant, true, email, Math.floor(Date.now() / 1000));
          await button('Sign in again').press('Enter');
          await page.getByLabel('Password').waitFor();
          await t.test(prefix + 'rotation guidance', async () => assert.ok(await described('Sign in with your work email', 'end your previous sessions')));
          await password();
          await code();
          if (committed) {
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
            await button('Continue session').press('Enter');
            await page.getByText('Session continued.').waitFor();
            await t.test(prefix + 'Continue preserves absolute cap', async () => assert.equal((await db.query(
              'SELECT hard_until::text FROM firm_access.sessions WHERE organization_id=$1 AND revoked_at IS NULL',
              [offer.firm])).rows[0]?.hard_until, deadline.rows[0].hard_until));
            await button('Sign out').press('Enter');
            await page.getByText('You signed out').waitFor();
            await button('Back to sign-in').press('Enter');
            await page.getByLabel('Firm code').waitFor();
            await t.test(prefix + 'firm code guidance', async () => assert.ok(await described('Firm code', 'Never enter a sign-in code')));
            await capture('return-dark');
          } else {
            await page.getByText('We couldn’t verify access').waitFor();
            await page.getByText(/ask your onboarding contact/).waitFor();
          }
          await t.test(prefix + 'fresh same-tenant challenge', () => assert.deepEqual(calls.slice(start),
            ['accounts:signInWithPassword', 'mfaSignIn:finalize', 'accounts:signInWithPassword', 'mfaSignIn:finalize']));
          if (committed) {
            // The post-logout form has no invitation hint. Enter the contact-supplied
            // code and obtain an authentication strictly later than revocation.
            const manual = calls.length;
            await page.getByLabel('Firm code').fill(tenant);
            await button('Continue').press('Enter');
            await page.getByLabel('Password').waitFor();
            await db.query('SELECT pg_sleep(1.1)');
            challenge = await sign(tenant, true, email, Math.floor(Date.now() / 1000));
            await password();
            await code();
            await page.locator('h1:focus').filter({ hasText: label }).waitFor();
            await t.test('manual firm code / fresh challenge', () => assert.deepEqual(calls.slice(manual),
              ['accounts:signInWithPassword', 'mfaSignIn:finalize']));
            await t.test('manual firm code / correct organization', async () =>
              assert.equal(await page.locator('h1').innerText(), label));
            await button('Sign out').press('Enter');
            await page.getByText('You signed out').waitFor();
          }
          await t.test(prefix + 'one submission', () => assert.equal(submissions, 1));
          await t.test(prefix + 'membership count', async () => assert.equal((await db.query(
            'SELECT FROM firm_access.memberships WHERE organization_id=$1', [offer.firm])).rowCount, Number(committed)));
          await t.test(prefix + 'activation receipt count', async () => assert.equal((await db.query(
            "SELECT FROM protected_audit.events WHERE organization_id=$1 AND outcome='activated'", [offer.firm])).rowCount, Number(committed)));
          await page.unroute(target);
        }
      } finally {
        await browser.close();
      }
    } else {
      const result = await post(south, proof);
      assert.equal(result.status, 204, 'organization / second session created');
      assert.ok(result.headers.has('set-cookie'), 'second session cookie required');
      southCookie = result.headers.get('set-cookie')!.split(';')[0];
    }
    await t.test('activation / one commit per accepted invitation', () => assert.equal(events.filter(event => event === 'activation.committed').length, process.env.INVITE_BROWSER ? 3 : 2));
    const rows = await db.query(`SELECT FROM firm_access.sessions s
      JOIN firm_access.memberships m ON m.id=s.membership_id AND m.organization_id=s.organization_id
      JOIN protected_audit.events e ON e.actor_id=m.id AND e.organization_id=m.organization_id
      WHERE m.role='administrator' AND m.active AND e.outcome='activated'
        AND s.idle_until-s.started_at=interval '1 hour' AND s.hard_until-s.started_at=interval '8 hours'
        AND s.organization_id IN ($1,$2)`, [north.firm, south.firm]);
    await t.test('activation / scoped audited administrator sessions', () => assert.equal(rows.rowCount, 2));
    await db.query("UPDATE firm_access.sessions SET idle_until=now()+interval '2 minutes' WHERE membership_id=$1", [member]);
    const continued = await access('continue', member);
    assert.equal(continued.status, 200, 'organization / Continue response before remaining time');
    await t.test('organization / idle time refreshed', async () => assert.ok((await continued.json()).remainingMs > 3_500_000));
    await db.query('UPDATE firm_access.memberships SET active=false WHERE id=$1', [member]);
    await db.query('UPDATE firm_access.memberships SET active=true WHERE id=$1', [member]);
    await t.test('organization / suspension ends entry', async () => assert.equal((await access('entry')).status, 403));
    await t.test('organization / no continuation after suspension', async () => assert.equal((await access('continue', member)).status, 503));
    assert.equal((await access('logout', member)).status, 204, 'organization / first logout');
    const returning = (token: string) => local(origin + '/api/initial/sign-in', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ token }),
    });
    await t.test('return / prior proof refused', async () => assert.equal((await returning(valid)).status, 403));
    await db.query('SELECT pg_sleep(1.1)');
    const fresh = await sign('north', true, email, Math.floor(Date.now() / 1000));
    disabled = true;
    try {
      await t.test('return / disabled account refused', async () => assert.equal((await returning(fresh)).status, 403));
    } finally {
      disabled = false;
    }
    const returnRace = await Promise.all([returning(fresh), returning(fresh)]);
    const winner = returnRace.find(result => result.status === 204)?.headers.get('set-cookie')?.split(';')[0];
    assert.ok(winner, 'return / simultaneous sign-in produced a handle');
    await t.test('return / one duplicate denied', () => assert.equal(returnRace.filter(result => result.status === 403).length, 1));
    await db.query('SELECT pg_sleep(1.1)');
    const next = await sign('north', true, email, Math.floor(Date.now() / 1000));
    await db.query('ALTER TABLE protected_audit.events RENAME TO unavailable_return');
    try {
      await t.test('return / receipt outage blocks issue', async () => assert.equal((await returning(next)).status, 403));
    } finally {
      await db.query('ALTER TABLE protected_audit.unavailable_return RENAME TO events');
    }
    await t.test('return / failed rotation preserves prior handle', async () => assert.equal((await access('entry', '', winner)).status, 200));
    assert.equal((await access('logout', member, winner)).status, 204, 'return / logout');
    if (!process.env.INVITE_BROWSER) {
      const reply = await access('logout', '', southCookie);
      assert.equal(reply.status, 204, 'organization / second logout');
      await t.test('organization / second session closed', async () => assert.equal((await access('entry', '', southCookie)).status, 403));
    }
  } finally {
    keys.mock.restore();
    const closed = server[Symbol.asyncDispose]();
    server.closeAllConnections();
    await closed;
  }
}

export { checkInitialActivation };
