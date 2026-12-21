import assert from 'node:assert/strict';
import pg from 'pg';
import type { ServerFixture, Setup } from './lifecycle.ts';

type RestoredCopy = ReturnType<typeof restoreClients> & { hold: () => Promise<void> };
type Inspect = (restored: RestoredCopy) => Promise<void>;
type Snapshot = ReturnType<typeof snapshotFixture>;

// Use a dedicated pending assignment, independent of previous panel cases.
// The synthetic panel login also identifies the exact operator session to preserve as revoked.
async function pendingAdministrator(setup: Setup) {
  const { approval } = await setup.approve('pending-admin@example.test');
  await setup.verify(approval, 'Restore Example');
  const before = setup.mail.length;
  const receipt = await setup.issue(approval);
  assert.ok(receipt?.status === 'accepted', 'restore / accepted synthetic handoff required');
  assert.equal(setup.mail.length, before + 1, 'restore / one initial invitation required');
  const { firm, invitation } = setup.mail[before];
  return { firm, invitation, approval, operator: setup.panel.digest };
}

function endpoint(pool: pg.Pool, database: 'principle_integration' | 'invite_test') {
  const value = pool.options.connectionString;
  assert.ok(value && URL.canParse(value), 'restore / fixture connection required');
  const url = new URL(value);
  assert.ok(url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' && url.port &&
    url.pathname === '/' + database && !url.search && !url.hash, 'restore / local fixture only');
  return url;
}

function restoreClients(server: ServerFixture, source: URL, pools: pg.Pool[]) {
  function target(pool: pg.Pool, role: string) {
    const url = endpoint(pool, 'invite_test');
    assert.ok(pools.includes(pool) && url.host === source.host && url.username === role,
      'restore / reuse only the expected fixture login');
    url.pathname = '/pri68_restore';
    return new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 2000, statement_timeout: 5000 });
  }

  return {
    owner: target(server.db, 'postgres'),
    home: target(server.logins.home, 'lifecycle_home'),
    verifier: target(server.logins.verifier, 'lifecycle_verifier'),
  };
}

// TEMPLATE requires a quiet source. Check all pools before releasing any
// connections. Never terminate another client's session.
async function prepareSource(control: pg.PoolClient, source: URL, pools: pg.Pool[], expectedSystemId: string) {
  await control.query("SET statement_timeout='7s'; SET lock_timeout='2s'");
  const identity = await control.query(`SELECT FROM pg_control_system()
    WHERE system_identifier::text=$1 AND current_database()='principle_integration'`, [expectedSystemId]);
  assert.equal(identity.rowCount, 1, 'restore / original fixture cluster required');
  for (const pool of pools) {
    assert.ok(endpoint(pool, 'invite_test').host === source.host, 'restore / all pools belong to this source');
    assert.ok(pool.totalCount === pool.idleCount && !pool.waitingCount, 'restore / active source work must finish');
  }
  for (const pool of pools) {
    for (let n = pool.idleCount; n > 0 && pool.idleCount; n--) {
      const idle = await pool.connect();
      idle.release(true);
    }
  }
}

async function inspectRestore(control: pg.PoolClient, clients: ReturnType<typeof restoreClients>,
  expectedSystemId: string, inspect: Inspect) {
  const { owner } = clients;
  async function verifyCopy() {
    const sealed = await owner.query(`SELECT FROM pg_database CROSS JOIN pg_control_system()
      WHERE system_identifier::text=$1 AND datname=current_database() AND datname='pri68_restore'
        AND NOT datallowconn`, [expectedSystemId]);
    assert.equal(sealed.rowCount, 1, 'restore / sealed copy in the verified fixture required');
  }

  // This operation is scoped to the sealed, non-serving copy. Check its
  // identity again inside the transaction immediately before invalidation.
  async function hold() {
    await owner.query('BEGIN');
    await verifyCopy();
    await owner.query(`UPDATE firm_access.organizations SET active=false WHERE active;
      UPDATE firm_access.sessions SET revoked_at=clock_timestamp() WHERE revoked_at IS NULL;
      UPDATE firm_access.operator_sessions SET revoked_at=clock_timestamp() WHERE revoked_at IS NULL;
      UPDATE firm_access.staff_invitations SET retired_at=clock_timestamp() WHERE retired_at IS NULL;
      UPDATE firm_access.invitations SET cancelled_at=clock_timestamp()
        WHERE consumed_at IS NULL AND cancelled_at IS NULL;
      COMMIT`);
  }

  // Wait for every client to finish connecting or closing before moving to
  // the next phase, including on failure. No worker or listener uses the copy.
  const connections = Object.values(clients);
  try {
    const opened = await Promise.allSettled(connections.map(client => client.connect()));
    assert.ok(opened.every(result => result.status === 'fulfilled'), 'restore / fixture connections required');
    await control.query('ALTER DATABASE pri68_restore ALLOW_CONNECTIONS false');
    await verifyCopy();
    await inspect({ ...clients, hold });
  } finally {
    const closed = await Promise.allSettled(connections.map(client => client.end()));
    assert.ok(closed.every(result => result.status === 'fulfilled'), 'restore / failed to close fixture connections');
  }
  const status = await control.query("SELECT datallowconn FROM pg_database WHERE datname='pri68_restore'");
  assert.equal(status.rows[0]?.datallowconn, false, 'restore / missing authority must keep all connections closed');
}

// The serial suite verifies the disposable cluster before supplying the pools.
// Register cleanup immediately after creating each database. A failed CREATE
// never gives this fixture ownership of a pre-existing database.
function snapshotFixture(cluster: pg.Pool, pools: pg.Pool[], expectedSystemId: string) {
  return async (server: ServerFixture, advanceSource: () => Promise<void>, inspect: Inspect) => {
    const source = endpoint(cluster, 'principle_integration');
    const clients = restoreClients(server, source, pools);
    const control = await cluster.connect();
    try {
      await prepareSource(control, source, pools, expectedSystemId);
      await control.query('CREATE DATABASE pri68_snapshot TEMPLATE invite_test ALLOW_CONNECTIONS false');
      try {
        await advanceSource();
        await control.query('CREATE DATABASE pri68_restore TEMPLATE pri68_snapshot');
        try {
          await inspectRestore(control, clients, expectedSystemId, inspect);
        } finally {
          await control.query('DROP DATABASE pri68_restore');
        }
      } finally {
        await control.query('DROP DATABASE pri68_snapshot');
      }
    } finally {
      control.release(true);
    }
  };
}

export { pendingAdministrator, snapshotFixture };
export type { RestoredCopy, Snapshot };
