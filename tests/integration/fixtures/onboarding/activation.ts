import { enableTestFeatures } from '../access/test-features.ts';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mock } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SignJWT } from 'jose';
import type { Pool } from 'pg';
import type { Invitations } from '../../../../apps/api/src/invitations.ts';
import { onboarding } from '../../../../apps/api/src/onboarding.ts';
import { loopback } from '../../../../apps/api/src/server.ts';
import type { Dispatch } from '../../../../apps/operator/server/operator-panel.ts';
import type { InitialInvitations, Login } from '../operator/approvals.ts';
import { certificate } from '../identity/certificate.ts';
import { reserveLoopback } from '../loopback.ts';

const email = 'welcome@example.test';
const project = 'example-project';

async function activationRoles(db: Pool, login: Login) {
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
      firm_access.activate(uuid,uuid,uuid,text,text,text,text,bigint,bigint,bytea) TO initial_verifier`);
  return { home, verifier: service };
}

function initialOffers(db: Pool, setup: InitialInvitations) {
  const { approve, verify, issue, send, mail } = setup;
  async function invite(name: string, tenant: string, uncertain = false) {
    const { approval } = await approve(email);
    await verify(approval, name);
    const before = mail.length;
    const delivery = uncertain
      ? { send: async (dispatch: Dispatch) => { mail.push(dispatch); return null; }, expected: 'unknown' }
      : { send, expected: 'accepted' };
    const result = await issue(approval, delivery.send);
    assert.equal(result?.status, delivery.expected, 'issue / delivery status');
    assert.equal(mail.length, before + 1, 'issue / one new dispatch');
    const offer = mail.at(-1)!;
    assert.equal(offer.address === email, true, 'issue / exact mailbox');
    await db.query('INSERT INTO firm_access.identity_tenants VALUES ($1,$2,$3)', [offer.firm, project, tenant]);
    await enableTestFeatures(db, offer.firm, ['staffInvitations']);
    return offer;
  }
  return invite;
}

// Both firms use the same subject and mailbox. Only the tenant distinguishes them.
function syntheticAccount() {
  const now = Math.floor(Date.now() / 1000);
  const { privateKey, cert } = certificate();
  const sign = (tenant: string, mfa = true, address = email, at = now - 5) => new SignJWT({
    iss: 'https://securetoken.google.com/' + project, aud: project, sub: 'same-subject',
    email: address, email_verified: true, auth_time: at, iat: Math.max(now, at), exp: Math.max(now, at) + 600,
    firebase: { tenant, sign_in_provider: 'password', sign_in_second_factor: mfa ? 'totp' : undefined },
  }).setProtectedHeader({ alg: 'RS256', kid: 'fixture' }).sign(privateKey);
  const account: { disabled: boolean; duringRead?: () => Promise<void> } = { disabled: false };
  const keys = mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    if (url.startsWith('https://identitytoolkit.googleapis.com/')) {
      await account.duringRead?.();
      const tenant = url.split('/')[7];
      if (!['north', 'south', 'closed', 'delayed', 'cancelled', 'before', 'after'].includes(tenant) || url !==
          'https://identitytoolkit.googleapis.com/v1/projects/example-project/tenants/' + tenant + '/accounts:lookup' ||
          options?.method !== 'POST' || new Headers(options.headers).get('authorization') !== 'Bearer fixture' ||
          options.body !== JSON.stringify({ localId: ['same-subject'] })) return new Response(null, { status: 403 });
      return Response.json({ users: [{ localId: 'same-subject', tenantId: tenant, email, disabled: account.disabled,
        emailVerified: true, validSince: String(now - 60) }] });
    }
    assert.equal(url === 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com', true, 'certificate request destination');
    return Response.json({ fixture: cert });
  });
  const freshProof = (tenant: string) => sign(tenant, true, email, Math.floor(Date.now() / 1000));
  return { account, sign, freshProof, restore: () => keys.mock.restore() };
}

async function activationHost(db: Pool, login: Login, setup: InitialInvitations, staff: Invitations) {
  const { home, verifier } = await activationRoles(db, login);
  const invite = initialOffers(db, setup);
  const north = await invite('North Example', 'north');
  const south = await invite('South Example', 'south');
  // Keep the original transport for loopback requests while provider calls are intercepted.
  const local = globalThis.fetch;
  const events: string[] = [];
  const reserved = await reserveLoopback();
  const origin = 'http://' + loopback + ':' + reserved.port;
  let deliveries = 0;
  const send: Invitations['send'] = (...args) => {
    deliveries++;
    return staff.send(...args);
  };
  const server = onboarding({
    webRoot: fileURLToPath(new URL('../../../../apps/web/dist/', import.meta.url)), origin,
    staff: { issuer: staff.issuer, observer: staff.observer, send },
    features: { organization: true, staffInvitations: [south.firm] },
    verifier, home, project, browserKey: 'public-test-key',
    accessToken: async () => 'fixture', signal: event => events.push(event),
  });
  const { account, sign, freshProof, restore } = syntheticAccount();
  async function close() {
    restore();
    const closed = server[Symbol.asyncDispose]();
    server.closeAllConnections();
    await closed;
  }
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
    return { db, email, north, south, invite, observer: setup.observer, account, sign, freshProof,
      local, events, origin, post, close, staffDeliveries: () => deliveries };
  } catch (error) {
    await close();
    throw error;
  }
}

type ActivationHost = Awaited<ReturnType<typeof activationHost>>;
export { activationHost };
export type { ActivationHost };
