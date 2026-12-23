import { enableTestFeatures } from '../access/test-features.ts';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import type { FeatureSettings } from '../../../../apps/api/src/features.ts';
import { onboarding } from '../../../../apps/api/src/onboarding.ts';
import { loopback } from '../../../../apps/api/src/server.ts';
import type { Login } from '../../api/initial-invitation.ts';
import { memberProvider, type Person } from '../identity/member-provider.ts';
import { reserveLoopback } from '../loopback.ts';
import { acceptStaffHandoff } from '../staff/handoff.ts';
import type { Setup } from './administrator.ts';
import { bounded, memberBrowser, type Participant } from './browser.ts';

type Mail = { address: string; link: string };
type Roles = { issuer: Pool; observer: Pool; sender: Pool };
type Staff = Person & { name: string };

async function customerRoles(db: Pool, login: Login) {
  const [verifier, home] = await Promise.all([login('web_verifier'), login('web_home')]);
  await db.query(`
    GRANT USAGE ON SCHEMA firm_access TO web_verifier, web_home;
    GRANT EXECUTE ON FUNCTION firm_access.initial_context(uuid,uuid),
      firm_access.initial_label(uuid,uuid),
      firm_access.activate(uuid,uuid,uuid,text,text,text,text,bigint,bigint,bytea),
      firm_access.staff_context(uuid,uuid,text,text[]),
      firm_access.accept_staff(uuid,uuid,text,text,text,text,bigint,bigint,bytea,text,text[]),
      firm_access.sign_in_with_members(text,text,text,text,bigint,bigint,bytea,text[]) TO web_verifier;
    GRANT EXECUTE ON FUNCTION firm_access.organization_entry_with_members(bytea,text[]),
      firm_access.end_session(bytea,uuid), firm_access.session_time(bytea,uuid),
      firm_access.continue_session(bytea,uuid), firm_access.own_profile(bytea,uuid,text[]) TO web_home`);
  return { verifier, home };
}

async function initialOffer(setup: Setup, admin: Person, label: string) {
  const { approval } = await setup.approve(admin.email);
  await setup.verify(approval, label);
  const before = setup.mail.length;
  const issued = await setup.issue(approval);
  assert.equal(issued?.status, 'accepted', 'member entry / operator handoff');
  assert.equal(setup.mail.length, before + 1, 'member entry / one operator invitation');
  return setup.mail[before];
}

// Keep the browser origin, pools, provider and sink across a rollout change.
// Each new server resolves its settings once, just as on a real restart.
function memberHost(t: TestContext, port: number, dependencies: Omit<Parameters<typeof onboarding>[0], 'features'>) {
  let server: ReturnType<typeof onboarding> | undefined;
  async function stop() {
    if (!server?.listening) return;
    const closed = server[Symbol.asyncDispose]();
    server.closeAllConnections();
    await closed;
  }
  t.after(stop);
  return async function restart(features: FeatureSettings) {
    await stop();
    server = onboarding({ ...dependencies, features });
    server.listen(port, loopback);
    await once(server, 'listening');
  };
}

async function memberEntry(t: TestContext, db: Pool, login: Login, setup: Setup, roles: Roles) {
  const admin = { subject: 'first', email: 'owner@example.test' };
  const first = { subject: 'first-staff', email: 'staff.one@example.test', name: 'River Sample' };
  const second = { subject: 'second-staff', email: 'staff.two@example.test', name: 'Brook Sample' };
  const pending = { subject: 'pending-staff', email: 'staff.pending@example.test', name: 'Sky Sample' };
  const cancelled = { subject: 'cancelled', email: 'cancelled@example.test' };
  const label = 'Orchard Example';
  const { firm, invitation } = await initialOffer(setup, admin, label);
  const pools = await customerRoles(db, login);
  const { port } = await reserveLoopback();
  const origin = 'http://' + loopback + ':' + port;
  const inbox: Mail[] = [];
  // Preserve loopback fetch for the lost-reply test before replacing provider requests.
  const local = globalThis.fetch;
  const provider = memberProvider([admin, first, second, pending, cancelled]);
  t.after(provider.close);
  const { project, tenant } = provider;
  await db.query('INSERT INTO firm_access.identity_tenants VALUES ($1,$2,$3)', [firm, project, tenant]);
  await enableTestFeatures(db, firm, ['staffInvitations', 'memberEntry']);
  const events: string[] = [];
  const restart = memberHost(t, port, {
    ...pools, origin, project, browserKey: 'public-test-key',
    accessToken: async () => 'fixture', signal: event => events.push(event),
    webRoot: fileURLToPath(new URL('../../../../apps/web/dist/', import.meta.url)),
    staff: { issuer: roles.issuer, observer: roles.observer,
      async send(address, reference, action, link) {
        if (!link) return 'unknown';
        const outcome = await acceptStaffHandoff(roles.sender, address, reference, action);
        if (outcome === 'sent') inbox.push({ address, link });
        return outcome;
      },
    },
  });
  await restart({ organization: true, staffInvitations: [firm], memberEntry: [firm] });
  const participant = await memberBrowser(t, origin, provider);
  const owner = await participant(admin);
  const ownerLink = origin + '/activate#' + firm + '/' + invitation + '/' + tenant;
  return {
    db, firm, label, origin, local, provider, inbox, events, restart, participant, owner, ownerLink,
    first, second, pending, cancelled,
  };
}

type Entry = Awaited<ReturnType<typeof memberEntry>>;

async function send(entry: Entry, person: Person) {
  const { owner, inbox, origin, firm } = entry;
  const count = inbox.length;
  await owner.page.getByLabel('Work email', { exact: true }).fill(person.email).catch(bounded('address invitation'));
  await owner.press('Send invitation');
  await owner.page.locator('fieldset:enabled article').waitFor();
  assert.equal(inbox.length, count + 1, 'member entry / exactly one staff handoff');
  const delivery = inbox[count];
  assert.ok(delivery.address === person.email, 'member entry / intended mailbox');
  assert.ok(delivery.link.startsWith(origin + '/join#' + firm + '/'), 'member entry / scoped staff link');
  return delivery.link;
}

type Recipient = { key: string; person: Staff; link: string; member: Participant };

async function invite(entry: Entry, person: Staff, key: string): Promise<Recipient> {
  const link = await send(entry, person);
  const member = await entry.participant(person);
  return { key, person, link, member };
}

export { invite, memberEntry, send };
export type { Entry, Recipient, Roles };
