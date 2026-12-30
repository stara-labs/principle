import assert from 'node:assert/strict';
import type { Pool } from 'pg';
import { initialInvitations } from '../operator/approvals.ts';
import { lifecycleFixture, type Logins, type ServerFixture, type Session, type Setup } from './lifecycle.ts';

type Roles = { runner: Pool; issuer: Pool; sender: Pool; observer: Pool };
type Feature = 'staffInvitations' | 'memberEntry' | 'membershipManagement';
type Setting = { firm: string; label: string; feature: Feature; released: boolean; enabled: boolean; version: string | null };

function panelClient(origin: string, panel: Setup['panel']) {
  // Capture loopback transport before the customer fixture intercepts
  // identity-provider requests. No authenticated request may be redirected.
  const local = globalThis.fetch;
  const url = origin + '/internal/api/features';
  const headers = { ...panel.signed, cookie: '__Host-operator=' + panel.token };
  function read(identity: HeadersInit = headers) {
    return local(url, { headers: identity, redirect: 'error' });
  }
  async function list(): Promise<Setting[]> {
    const response = await read();
    assert.equal(response.status, 200, 'firm features / named operator can read assignments');
    const rows = await response.json().catch(() => null);
    assert.ok(Array.isArray(rows), 'firm features / expected assignment list');
    return rows;
  }
  function write(body: object, identity: HeadersInit = headers, source = origin) {
    return local(url, { method: 'POST', redirect: 'error', body: JSON.stringify(body),
      headers: { ...identity, origin: source, 'content-type': 'application/json' } });
  }
  const invitations = (site: string, actor: Session) => local(site + '/api/admin/invitations', {
    headers: { cookie: actor.cookie }, redirect: 'error',
  });
  return { origin, panel, headers, read, list, write, invitations };
}

function change(firm: string, feature: Feature, enabled: boolean, expected: string | null = null) {
  return { firm, feature, enabled, expected, reason: 'approved_rollout', confirm: enabled ? 'enable' : 'disable' };
}

async function configure(db: Pool, actor: string, north: string, south: string) {
  await db.query(`
    GRANT EXECUTE ON FUNCTION firm_access.organization_features(bytea,text[]) TO lifecycle_home;
    GRANT EXECUTE ON FUNCTION firm_access.panel_features(bytea),
      firm_access.panel_set_feature(bytea,uuid,text,boolean,uuid,text) TO principle_staging_operator_primary`);
  await db.query('INSERT INTO firm_access.feature_operators(actor_id,organization_id) VALUES ($1,$2),($1,$3)',
    [actor, north, south]);
  await db.query("UPDATE firm_access.feature_releases SET released=false WHERE feature='membershipManagement'");
}

type Panel = ReturnType<typeof panelClient>;
type Scenario = {
  operator: Panel; customer: ServerFixture; north: Session; south: Session; member: Session; unassigned: string;
  actor: string;
};

async function withFeatures(db: Pool, roles: Roles, logins: Logins, previous: Setup, run: (s: Scenario) => Promise<void>) {
  // Earlier revocation checks retired both types of session. Reuse only
  // the restricted principals and issue fresh operator and customer sessions.
  const setup = await initialInvitations(db, previous);
  await setup.panel.run(async () => { throw new Error('unexpected panel delivery'); }, async origin => {
    const operator = panelClient(origin, setup.panel);
    const customer = await lifecycleFixture(db, setup, logins, roles.issuer, roles.observer);
    try {
      const { admin: north } = await customer.team('North Shore Accounting');
      const { admin: south } = await customer.team('South Creek Partners');
      const { firm: unassigned } = await customer.team('Unassigned Firm');
      const member = await customer.staff(north, 'Morgan');
      await db.query('DELETE FROM firm_access.firm_features WHERE organization_id=ANY($1)',
        [[north.firm, south.firm, unassigned]]);
      await configure(db, setup.actor, north.firm, south.firm);
      // Cut over to the new host once. All subsequent changes and denials
      // run on these same two listeners with the original session handles.
      await customer.restart({ organization: true, managed: true,
        staffInvitations: 'all', memberEntry: 'all', membershipManagement: 'all' });
      await run({ operator, customer, north, south, member, unassigned, actor: setup.actor });
    } finally {
      await customer.close();
    }
  });
}

export { change, withFeatures };
export type { Feature, Logins, Panel, Roles, Scenario, Setup };
