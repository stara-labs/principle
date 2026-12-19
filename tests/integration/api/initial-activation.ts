import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mock } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SignJWT } from 'jose';
import type pg from 'pg';
import { initialActivation } from '../../../apps/api/src/initial-activation.ts';
import { createApiServer, loopback } from '../../../apps/api/src/server.ts';
import { observeInitial } from './operator-panel.ts';
import type { Dispatch } from '../../../apps/operator/server/operator-panel.ts';
import { certificate } from '../fixtures/identity/certificate.ts';
import type { checkInitialInvitation, Login } from './initial-invitation.ts';

async function checkInitialActivation(t: TestContext, db: pg.Pool, login: Login, setup: Awaited<ReturnType<typeof checkInitialInvitation>>) {
  const service = await login('initial_verifier');
  await db.query(`
    GRANT USAGE ON SCHEMA firm_access TO initial_verifier;
    GRANT EXECUTE ON FUNCTION firm_access.initial_context(uuid,uuid),
      firm_access.initial_label(uuid,uuid),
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
  const sign = (tenant: string, mfa = true, address = email) => new SignJWT({
    iss: 'https://securetoken.google.com/' + project, aud: project, sub: 'same-subject',
    email: address, email_verified: true, auth_time: now - 5, iat: now, exp: now + 600,
    firebase: { tenant, sign_in_provider: 'password', sign_in_second_factor: mfa ? 'totp' : undefined },
  }).setProtectedHeader({ alg: 'RS256', kid: 'fixture' }).sign(privateKey);
  const local = globalThis.fetch;
  const events: string[] = [];
  let duringRead: (() => Promise<void>) | undefined;
  let disabled = false;
  let origin = '';
  const server = createApiServer(undefined, fileURLToPath(new URL('../../../apps/web/dist/', import.meta.url)), undefined,
    (request, response) => initialActivation(origin, service, async key => {
      await duringRead?.();
      return {
      ...key, email, disabled, emailVerified: true, validAfterSeconds: now - 60,
      };
    }, event => events.push(event))(request, response));
  const keys = mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url === 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com', true, 'certificate request destination');
    return Response.json({ fixture: cert });
  });
  try {
    server.listen(0, loopback);
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object', 'activation listener bound');
    origin = 'http://' + loopback + ':' + address.port;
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

    const proof = await sign('south');
    if (process.env.INVITE_BROWSER) {
      const { chromium } = await import(process.env.INVITE_BROWSER);
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({ viewport: { width: 320, height: 720 } });
        page.setDefaultTimeout(10000);
        await page.addInitScript((token: string) => {
          let first = true;
          window.principleIdentity = { async signInWithAuthenticator() {
            if (first) { first = false; return null; }
            return token;
          } };
        }, proof);
        await page.goto(origin + '/activate#invalid');
        await page.locator('h1:focus').filter({ hasText: 'This invitation can’t be used' }).waitFor();
        await page.getByText(/Don’t forward the link/).waitFor();
        await page.goto(origin + '/activate#' + south.firm + '/' + south.invitation);
        const button = (name: string) => page.getByRole('button', { name, exact: true });
        await button('Verify work email').press('Enter');
        await page.getByText('Authenticator setup didn’t finish').waitFor();
        await t.test('activation / fragment removed', () => assert.equal(page.url() === origin + '/activate', true));
        await button('Back to sign-in').press('Enter');
        await button('Verify work email').press('Enter');
        await page.getByRole('heading', { name: 'Join South Example as Organization Administrator?' }).waitFor();
        assert.equal((await page.context().cookies()).length, 0, 'no session before acceptance');
        await button('Accept invitation').press('Enter');
        await page.getByText('Administrator setup complete').waitFor();
        const cookies = await page.context().cookies();
        assert.equal(cookies.length, 1, 'activation / exactly one session cookie');
        const cookie = cookies[0];
        await t.test('cookie / host prefix', () => assert.equal(cookie.name, '__Host-principle'));
        await t.test('cookie / HTTP only', () => assert.equal(cookie.httpOnly, true));
        await t.test('cookie / secure', () => assert.equal(cookie.secure, true));
        await t.test('cookie / same site', () => assert.equal(cookie.sameSite, 'Strict'));
        await t.test('cookie / root path', () => assert.equal(cookie.path, '/'));
      } finally {
        await browser.close();
      }
    } else {
      assert.equal((await post(south, proof)).status, 204, 'second firm activation');
    }
    await t.test('activation / two commits', () => assert.equal(events.filter(event => event === 'activation.committed').length, 2));
    const rows = await db.query(`SELECT FROM firm_access.sessions s
      JOIN firm_access.memberships m ON m.id=s.membership_id AND m.organization_id=s.organization_id
      JOIN protected_audit.events e ON e.actor_id=m.id AND e.organization_id=m.organization_id
      WHERE m.role='administrator' AND m.active AND e.outcome='activated'
        AND s.idle_until-s.started_at=interval '1 hour' AND s.hard_until-s.started_at=interval '8 hours'
        AND s.organization_id IN ($1,$2)`, [north.firm, south.firm]);
    await t.test('activation / scoped audited administrator sessions', () => assert.equal(rows.rowCount, 2));
  } finally {
    keys.mock.restore();
    const closed = server[Symbol.asyncDispose]();
    server.closeAllConnections();
    await closed;
  }
}

export { checkInitialActivation };
