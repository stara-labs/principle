import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { checkInvitations } from './invitations.ts';

const command = 'SELECT * FROM provisioning.provision_synthetic()';

async function checkProvisioningPermissions(owner: pg.Pool, operator: pg.Pool, migration: string, password: string) {
  await owner.query(`
    CREATE ROLE fixture_owner NOLOGIN;
    GRANT CREATE ON DATABASE principle_synthetic TO fixture_owner;
    CREATE ROLE fixture_operator LOGIN PASSWORD '${password}';
    SET ROLE fixture_owner;
    ${migration}
    RESET ROLE;
  `);
  await assert.rejects(operator.query(command), { code: '42501' });
  await owner.query(`
    GRANT USAGE ON SCHEMA provisioning TO fixture_operator;
    GRANT EXECUTE ON FUNCTION provisioning.provision_synthetic() TO fixture_operator;
  `);
  const invoke = async () => (await operator.query(command)).rows[0];
  assert.deepEqual(await invoke(), { outcome: 'denied', organization_id: null });
  await owner.query(`
    INSERT INTO provisioning.operators (login_oid, actor_id)
    VALUES ('fixture_operator'::regrole, gen_random_uuid());
    ALTER TABLE provisioning.events ADD CONSTRAINT simulate_failure CHECK (outcome = 'denied');
  `);
  await assert.rejects(invoke(), { code: '23514' });
  assert.equal((await owner.query('SELECT * FROM provisioning.organizations')).rowCount, 0);
  await owner.query('ALTER TABLE provisioning.events DROP CONSTRAINT simulate_failure');

  await owner.query('ALTER TABLE provisioning.organizations ADD CONSTRAINT unavailable CHECK (false)');
  assert.deepEqual(await invoke(), { outcome: 'failed', organization_id: null });
  await owner.query('ALTER TABLE provisioning.organizations DROP CONSTRAINT unavailable');
  return invoke;
}

async function checkConcurrentProvisioning(t: TestContext, owner: pg.Pool, operator: pg.Pool,
  invoke: Awaited<ReturnType<typeof checkProvisioningPermissions>>) {
  // Hold the first insert open until the other seven sessions contend for it.
  const first = await operator.connect();
  let results;
  let drain: Promise<unknown> | undefined;
  try {
    await first.query('BEGIN');
    const created = (await first.query(command)).rows[0];
    const pending = Promise.allSettled(Array.from({ length: 7 }, invoke));
    drain = pending;
    const deadline = Date.now() + 10_000;
    while (true) {
      const waiting = await owner.query(`
        SELECT pid FROM pg_stat_activity WHERE usename = 'fixture_operator'
        AND wait_event_type = 'Lock' AND query = $1
      `, [command]);
      if (waiting.rowCount === 7) break;
      assert.ok(Date.now() < deadline, 'expected seven concurrent waiters');
      await delay(50);
    }
    await first.query('COMMIT');
    results = [created, ...(await pending).map(result => {
      assert.equal(result.status, 'fulfilled');
      return result.value;
    })];
  } finally {
    first.release(true);
    await drain;
  }
  const { rows: organizations } = await owner.query('SELECT * FROM provisioning.organizations');
  assert.equal(organizations.length, 1, 'provisioning / one organization');
  const id = organizations[0].id;
  await t.test('provisioning / stable identifier', () => assert.match(id, /^[0-9a-f-]{36}$/));
  await t.test('provisioning / single creator', () => assert.equal(results.filter(r => r.outcome === 'created').length, 1));
  await t.test('provisioning / replays', () => assert.equal(results.filter(r => r.outcome === 'replayed').length, 7));
  assert.ok(results.every(r => r.organization_id === id));
  assert.deepEqual(await invoke(), { outcome: 'replayed', organization_id: id });
  for (const table of ['organizations', 'operators', 'events']) {
    await assert.rejects(operator.query('SELECT * FROM provisioning.' + table), { code: '42501' });
  }
  await assert.rejects(operator.query('DELETE FROM provisioning.events'), { code: '42501' });
  await assert.rejects(operator.query("SELECT provisioning.provision_synthetic('another-firm')"), { code: '42883' });
  return id;
}

async function checkProvisioningReceipts(t: TestContext, owner: pg.Pool, password: string, id: string) {
  const { rows } = await owner.query(`
    SELECT e.*, o.actor_id AS expected_actor FROM provisioning.events e
    JOIN provisioning.operators o USING (login_oid)
  `);
  await t.test('provisioning / event outcomes', () => assert.deepEqual(rows.map(row => row.outcome).sort(),
    ['created', 'denied', 'failed', ...Array(8).fill('replayed')]));
  await t.test('provisioning / distinct event ids', () => assert.equal(new Set(rows.map(row => row.event_id)).size, 11));
  for (const [index, row] of rows.entries()) {
    await t.test('provisioning / action ' + index, () => assert.equal(row.action, 'organization.provision'));
    await t.test('provisioning / source ' + index, () => assert.equal(row.source, 'operator.sql'));
    await t.test('provisioning / reason ' + index, () => assert.equal(row.reason, 'synthetic-onboarding'));
    await t.test('provisioning / request key ' + index, () => assert.equal(row.request_key, 'synthetic-firm-01'));
    await t.test('provisioning / actor ' + index, () => assert.equal(row.actor_id, row.outcome === 'denied' ? null : row.expected_actor));
    await t.test('provisioning / firm ' + index, () => assert.equal(row.organization_id, ['denied', 'failed'].includes(row.outcome) ? null : id));
    await t.test('provisioning / configuration ' + index, () => assert.equal(row.configuration, 'synthetic-only'));
    assert.ok(row.occurred_at instanceof Date);
    assert.ok(!JSON.stringify(row).includes(password));
  }
  const { rows: [grants] } = await owner.query(`
    SELECT count(*)::int AS memberships FROM pg_auth_members
    WHERE member = 'fixture_operator'::regrole
  `);
  await t.test('provisioning / no membership', () => assert.equal(grants.memberships, 0));
}

async function checkProvisioning(t: TestContext, cluster: pg.Pool, connectionString: string) {
  const migration = await readFile(new URL('../fixtures/operator/provision.sql', import.meta.url), 'utf8');
  const database = 'principle_synthetic';
  await cluster.query('CREATE DATABASE principle_synthetic');
  const url = new URL(connectionString);
  url.pathname = '/' + database;
  const owner = new pg.Pool({ connectionString: url.href });
  const password = randomUUID();
  url.username = 'fixture_operator';
  url.password = password;
  const operator = new pg.Pool({ connectionString: url.href });
  try {
    const invoke = await checkProvisioningPermissions(owner, operator, migration, password);
    const id = await checkConcurrentProvisioning(t, owner, operator, invoke);
    await checkProvisioningReceipts(t, owner, password, id);
    await checkInvitations(t, owner, operator, id, password);
    await owner.query('DELETE FROM provisioning.operators');
    assert.deepEqual(await invoke(), { outcome: 'denied', organization_id: null });
  } finally {
    await Promise.all([operator.end(), owner.end()]);
  }
}

export { checkProvisioning };
