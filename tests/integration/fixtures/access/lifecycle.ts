import { enableTestFeatures } from './test-features.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mock } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { SignJWT } from 'jose';
import type { Pool } from 'pg';
import { onboarding } from '../../../../apps/api/src/onboarding.ts';
import type { FeatureSettings } from '../../../../apps/api/src/features.ts';
import type { Notice } from '../../../../apps/api/src/memberships.ts';
import type { Observation, Operation } from '../../../../apps/api/src/database/memberships.repository.ts';
import { sessionDigest } from '../../../../apps/api/src/request-guard.ts';
import { customerRoutes } from '../../../../apps/api/src/customer.ts';
import { createApiServer, loopback } from '../../../../apps/api/src/server.ts';
import { reserveLoopback } from '../loopback.ts';
import type { checkInitialInvitation, Login } from '../../api/initial-invitation.ts';
import { certificate } from '../identity/certificate.ts';

type Setup = Awaited<ReturnType<typeof checkInitialInvitation>>;
type Person = { tenant: string; subject: string; email: string };
type Session = Person & { firm: string; member: string; cookie: string; digest: Buffer };
type Member = {
  id: string; role: 'member' | 'administrator'; name: string; email: string; version: string;
  status: 'active' | 'suspended' | 'removed';
};
type ServerFixture = Awaited<ReturnType<typeof lifecycleFixture>>;
const project = 'example-project';
const issuerName = 'https://securetoken.google.com/' + project;
const now = () => Math.floor(Date.now() / 1000);
const command = (target: Member, operation: Operation, token: string | null = null) => ({
  target: target.id, version: target.version, role: target.role, operation, requestId: randomUUID(), token,
});

// Parser errors can quote the response. Keep diagnostics to the named
// observation and a boolean match, even for a malformed response.
async function receipt(response: Response) {
  const result: unknown = await response.json().catch(() => null);
  if (isDeepStrictEqual(result, { outcome: 'changed' })) return 'changed';
  if (isDeepStrictEqual(result, { outcome: 'replayed' })) return 'replayed';
  throw new Error('membership / unrecognized change receipt');
}

// Wait for both requests before advancing the scenario or closing its server.
// A transport failure must identify the failed request without logging its body.
async function competingChanges(scenario: string, first: Promise<Response>, second: Promise<Response>) {
  const results = await Promise.allSettled([first, second]);
  return results.map((result, index) => {
    if (result.status === 'rejected') assert.fail(scenario + ' / request ' + (index + 1) + ' did not return');
    return result.value;
  });
}

async function restrictedLogins(db: Pool, login: Login) {
  const manager = await login('lifecycle_manager');
  const noticeObserver = await login('lifecycle_notices');
  const home = await login('lifecycle_home');
  const verifier = await login('lifecycle_verifier');
  await db.query(`
    GRANT USAGE ON SCHEMA firm_access TO lifecycle_manager, lifecycle_verifier, lifecycle_home;
    GRANT EXECUTE ON FUNCTION firm_access.member_directory(bytea,uuid,text[]),firm_access.membership_ended(bytea),
      firm_access.change_membership(bytea,uuid,uuid,uuid,text,uuid,text,text,text,text,text,bigint,bigint,text[])
      TO lifecycle_manager;
    GRANT USAGE ON SCHEMA protected_audit TO lifecycle_notices;
    GRANT EXECUTE ON FUNCTION protected_audit.observe_membership_notice(uuid,text) TO lifecycle_notices;
    GRANT EXECUTE ON FUNCTION firm_access.initial_context(uuid,uuid),firm_access.initial_label(uuid,uuid),
      firm_access.activate(uuid,uuid,uuid,text,text,text,text,bigint,bigint,bytea),firm_access.staff_context(uuid,uuid,text,text[]),
      firm_access.accept_staff(uuid,uuid,text,text,text,text,bigint,bigint,bytea,text,text[]),
      firm_access.sign_in(text,text,text,text,bigint,bigint,bytea),
      firm_access.sign_in_with_members(text,text,text,text,bigint,bigint,bytea,text[]) TO lifecycle_verifier;
    GRANT EXECUTE ON FUNCTION firm_access.organization_entry(bytea),
      firm_access.organization_entry_with_members(bytea,text[]),firm_access.own_profile(bytea,uuid,text[]),
      firm_access.end_session(bytea,uuid),firm_access.session_time(bytea,uuid),
      firm_access.continue_session(bytea,uuid) TO lifecycle_home`);
  return { manager, noticeObserver, home, verifier };
}

function identityProvider() {
  const { privateKey, cert } = certificate();
  const accounts = new Map<string, Person>();
  function sign(person: Person, at = now(), mfa = true) {
    return new SignJWT({
      iss: issuerName, aud: project, sub: person.subject, email: person.email, email_verified: true,
      auth_time: at, iat: now(), exp: now() + 600, firebase: { tenant: person.tenant,
        sign_in_provider: 'password', sign_in_second_factor: mfa ? 'totp' : undefined },
    }).setProtectedHeader({ alg: 'RS256', kid: 'fixture' }).sign(privateKey);
  }

  function intercept() {
    return mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
      if (url === 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com') {
        return Response.json({ fixture: cert });
      }
      const tenant = url.split('/')[7];
      if (url !== 'https://identitytoolkit.googleapis.com/v1/projects/example-project/tenants/' + tenant +
          '/accounts:lookup' || options?.method !== 'POST' || new Headers(options.headers).get('authorization') !== 'Bearer fixture') {
        throw new Error('unexpected provider request');
      }
      const subject = JSON.parse(String(options.body)).localId[0];
      const person = accounts.get(tenant + ':' + subject);
      if (!person) return new Response(null, { status: 403 });
      return Response.json({ users: [{ localId: subject, tenantId: tenant, email: person.email, disabled: false,
        emailVerified: true, validSince: String(now() - 3600) }] });
    });
  }
  return { accounts, sign, intercept };
}

function memberClient(origin: string, local: typeof fetch) {
  // Never reuse an idle test socket across host restarts. A failed
  // command must stay failed, without transport retries.
  function post(path: string, session?: Session, body?: object, source = origin) {
    return local(origin + '/api/' + path, {
      method: 'POST', headers: { connection: 'close', origin: source, 'content-type': 'application/json',
        ...(session && { cookie: session.cookie, 'x-principle-member': session.member }) },
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(7000),
    });
  }

  async function enter(person: Person, firm: string, response: Response): Promise<Session> {
    assert.equal(response.status, 204, 'lifecycle / authenticated session issued');
    const cookie = response.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie, 'lifecycle / managed login returned a cookie');
    const digest = sessionDigest(cookie.split('=')[1]);
    assert.ok(digest, 'lifecycle / cookie contains an opaque handle');
    const entry = await local(origin + '/api/organization/entry', {
      method: 'POST', headers: { connection: 'close', origin, cookie, 'content-type': 'application/json' },
    });
    assert.equal(entry.status, 200, 'lifecycle / protected organization entry');
    const result = await entry.json().catch(() => null);
    assert.ok(result?.firm === firm && result.member, 'lifecycle / exact session scope');
    return { ...person, firm: result.firm, member: result.member, digest, cookie };
  }

  async function issue(actor: Session, email: string) {
    const response = await post('admin/invitations', actor,
      { operation: 'issue', firm: actor.firm, email, requestId: randomUUID() });
    assert.equal(response.status, 200, 'lifecycle / issue staff offer');
    const reference = (await response.json().catch(() => null))?.reference;
    assert.ok(reference, 'lifecycle / issued offer reference');
    return String(reference);
  }

  async function directory(actor: Session): Promise<Member[]> {
    const reply = await post('admin/members', actor);
    assert.equal(reply.status, 200, 'lifecycle / authorized staff list');
    const members = (await reply.json().catch(() => null))?.members;
    assert.ok(Array.isArray(members), 'lifecycle / expected membership list');
    return members;
  }

  async function find(actor: Session, target: Session) {
    const row = (await directory(actor)).find(person => person.id === target.member);
    assert.ok(row, 'lifecycle / required target visible in scoped list');
    return row;
  }
  const change = (actor: Session, body: object) => post('admin/members/change', actor, body);
  return { post, enter, issue, directory, find, change };
}

function teamFactory(db: Pool, setup: Setup, identity: ReturnType<typeof identityProvider>,
  client: ReturnType<typeof memberClient>) {
  const { sign, accounts } = identity;
  const { post, enter, issue } = client;

  async function inviteStaff(sender: Session, name: string) {
    const email = name.toLowerCase() + '@example.test';
    const person = { subject: name.toLowerCase(), tenant: sender.tenant, email };
    accounts.set(person.tenant + ':' + person.subject, person);
    const invitation = await issue(sender, email);
    return { person, invitation, firm: sender.firm, displayName: name };
  }

  async function staff(sender: Session, name: string) {
    const { person, invitation } = await inviteStaff(sender, name);
    return enter(person, sender.firm, await post('staff/activation', undefined,
      { token: await sign(person), invitation, firm: sender.firm, displayName: name }));
  }

  async function inviteAdministrator(label: string) {
    const person = { tenant: randomUUID(), subject: 'admin', email: 'owner@example.test' };
    accounts.set(person.tenant + ':' + person.subject, person);
    const { approval } = await setup.approve(person.email);
    await setup.verify(approval, label);
    const before = setup.mail.length;
    const receipt = await setup.issue(approval, setup.send);
    assert.equal(receipt?.status, 'accepted', 'lifecycle / confirmed administrator handoff');
    assert.equal(setup.mail.length, before + 1, 'lifecycle / one initial dispatch');
    const { firm, invitation } = setup.mail[before];
    await db.query('INSERT INTO firm_access.identity_tenants VALUES ($1,$2,$3)', [firm, project, person.tenant]);
    return { person, firm, invitation, approval };
  }

  async function team(label = 'Cedar Example') {
    const { person, firm, invitation } = await inviteAdministrator(label);
    const admin = await enter(person, firm, await post('initial/activation', undefined,
      { token: await sign(person), firm, invitation }));
    await enableTestFeatures(db, firm, ['staffInvitations', 'memberEntry', 'membershipManagement']);
    const backup = await staff(admin, 'Harper');
    // PRI-72 is separate. Only the disposable owner establishes the second
    // administrator and backdates both sessions for the MFA freshness checks.
    await db.query("UPDATE firm_access.memberships SET role='administrator' WHERE id=$1", [backup.member]);
    await db.query(`UPDATE firm_access.sessions SET started_at=started_at-interval '4 minutes',
      hard_until=hard_until-interval '4 minutes',idle_until=idle_until-interval '4 minutes'
      WHERE organization_id=$1`, [firm]);
    return { admin, backup, firm };
  }
  return { inviteAdministrator, inviteStaff, staff, team };
}

type Logins = Awaited<ReturnType<typeof restrictedLogins>>;

async function lifecycleFixture(db: Pool, setup: Setup, logins: Logins, issuer: Pool, observer: Pool) {
  const events: string[] = [];
  const includesJoinLink: boolean[] = [];
  const notices: Notice[] = [];
  let verdict: Observation | 'interrupt' = 'accepted';
  const identity = identityProvider();
  const { port } = await reserveLoopback();
  const origin = 'http://' + loopback + ':' + port;
  const client = memberClient(origin, globalThis.fetch);
  const teams = teamFactory(db, setup, identity, client);
  const all: FeatureSettings = {
    organization: true, staffInvitations: 'all', memberEntry: 'all', membershipManagement: 'all',
  };
  const webRoot = fileURLToPath(new URL('../../../../apps/web/dist/', import.meta.url));
  async function restartCustomer(firms: Session[], sender: Pool) {
    await stop();
    const config = { browserKey: 'synthetic-key', firms: firms.map(({ firm, tenant }) => ({ id: firm, tenant })) };
    const pools = { ...logins, issuer, observer, sender, notices: logins.noticeObserver };
    server = createApiServer(undefined, webRoot, customerRoutes(config, pools, webRoot, origin));
    await listen();
  }
  function host(features: FeatureSettings, stagingNotices = false) {
    return onboarding({
      origin, features, project, verifier: logins.verifier, home: logins.home, browserKey: 'synthetic-key',
      accessToken: async () => 'fixture', signal: event => events.push(event),
      webRoot,
      staff: features.staffInvitations ? { issuer, observer, send: async (_address, _reference, _action, link) => {
        includesJoinLink.push(link !== undefined);
        return 'sent';
      } } : undefined,
      memberLifecycle: { manager: logins.manager, noticeObserver: logins.noticeObserver,
        notify: stagingNotices ? 'protected-staging-sink' : async notice => {
          notices.push(notice);
          if (verdict === 'interrupt') throw new Error('synthetic notice acknowledgement loss');
          return verdict;
        } },
    });
  }

  // Replace the host at the same origin. The browser keeps its session and
  // open confirmation, but the new process resolves its own immutable scope.
  let server = host(all);
  const transport = identity.intercept();
  async function stop() {
    if (!server.listening) return;
    const stopped = server[Symbol.asyncDispose]();
    server.closeAllConnections();
    await stopped;
  }
  async function listen() {
    server.listen(port, loopback);
    await once(server, 'listening');
  }
  async function restart(features = all, stagingNotices = false) {
    await stop();
    server = host(features, stagingNotices);
    await listen();
  }
  async function close() {
    try {
      await stop();
    } finally {
      transport.mock.restore();
    }
  }
  try {
    await listen();
  } catch (error) {
    await close();
    throw error;
  }

  return { db, origin, logins, ...teams, sign: identity.sign, ...client, events, notices, includesJoinLink, restart, restartCustomer,
    setOutcome(next: Observation | 'interrupt') { verdict = next; }, close };
}

export { lifecycleFixture, command, competingChanges, issuerName, now, receipt, restrictedLogins };
export type { Logins, Session, ServerFixture, Setup };
