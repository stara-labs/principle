import { enableTestFeatures } from './test-features.ts';
import assert from 'node:assert/strict';
import type { Pool, PoolClient } from 'pg';
import { initialInvitations } from '../operator/approvals.ts';
import { lifecycleFixture, type Logins, type ServerFixture, type Setup } from './lifecycle.ts';
import type { Roles } from './firm-features.ts';

async function administrator(server: ServerFixture, label: string) {
  const { person, firm, invitation } = await server.inviteAdministrator(label);
  const reply = await server.post('initial/activation', undefined, { firm, invitation, token: await server.sign(person) });
  return server.enter(person, firm, reply);
}

async function invitations(server: ServerFixture) {
  const north = await administrator(server, 'North Example');
  const south = await administrator(server, 'South Example');
  await enableTestFeatures(server.db, north.firm, ['staffInvitations', 'memberEntry']);
  const member = await server.staff(north, 'Robin');
  const staff = await server.inviteStaff(north, 'Sam');
  const initial = await server.inviteAdministrator('Pending Example');
  return { server, north, south, member, staff, initial };
}

type Restoration = Awaited<ReturnType<typeof invitations>>;

async function withRestoration(db: Pool, roles: Roles, logins: Logins, previous: Setup, run: (s: Restoration) => Promise<void>) {
  const setup = await initialInvitations(db, previous);
  const server = await lifecycleFixture(db, setup, logins, roles.issuer, roles.observer);
  try {
    await run(await invitations(server));
  } finally {
    await server.close();
  }
}

// Fixture transitions model committed standing only. They do not supply
// emergency authority or constitute an approved recovery procedure.
async function hold(db: Pool, firm: string) {
  const change = await db.query('UPDATE firm_access.organizations SET active=false WHERE id=$1 AND active', [firm]);
  assert.equal(change.rowCount, 1, 'restoration / fixture must hold one active firm');
}

async function beginRestoration(db: Pool | PoolClient, firm: string) {
  const { rows: [row] } = await db.query(`UPDATE firm_access.organizations SET active=true WHERE id=$1 AND NOT active
    RETURNING restoring_transaction::text AS restoration`, [firm]);
  assert.ok(row?.restoration, 'restoration / pending transition required');
  return String(row.restoration);
}

async function seal(db: Pool | PoolClient, firm: string, restoration: string) {
  return (await db.query('SELECT firm_access.seal_restoration($1,$2) AS completed', [firm, restoration])).rows[0]?.completed;
}

export { beginRestoration, hold, seal, withRestoration };
export type { Restoration };
