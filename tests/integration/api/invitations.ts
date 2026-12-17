import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type pg from 'pg';

const command = 'SELECT * FROM provisioning.first_admin($1, $2, $3, $4)';
const alex = 'alex.lee@firm.example';
const sam = 'sam.chen@firm.example';
const denied = { outcome: 'denied', invitation_id: null };

export async function checkInvitations(owner: pg.Pool, operator: pg.Pool, org: string, password: string) {
  const sql = await readFile(new URL('../../../apps/api/operator/first-admin.sql', import.meta.url), 'utf8');
  await owner.query(`SET ROLE fixture_owner; ${sql} RESET ROLE;`);
  const issue = async (email: string | null = alex, previous: string | null = null, target = org) =>
    (await operator.query(command, ['issue', target, email, previous])).rows[0];
  const cancel = async (id: string, target = org) =>
    (await operator.query(command, ['cancel', target, null, id])).rows[0];
  const snapshot = async () => (await owner.query(`
    SELECT i.*, d.recipient AS delivered_to,
      extract(epoch FROM (i.expires_at - i.issued_at))::int AS lifetime
    FROM provisioning.first_admin_invitations i
    LEFT JOIN provisioning.test_delivery d ON i.id = d.invitation_id
    ORDER BY i.issued_at
  `)).rows;

  await assert.rejects(issue(), { code: '42501' });
  await owner.query('GRANT EXECUTE ON FUNCTION provisioning.first_admin(text,uuid,text,uuid) TO fixture_operator');
  assert.deepEqual(await issue(), denied); // Mapped provisioner without invitation authority.
  await owner.query("INSERT INTO provisioning.invitation_permissions VALUES ('fixture_operator'::regrole, 'issue')");
  for (const email of [null, '', 'other@firm.example', alex.toUpperCase(), alex + ' ', alex + '\n' + sam]) {
    assert.deepEqual(await issue(email), denied);
  }
  assert.deepEqual(await issue(alex, null, randomUUID()), denied);
  await assert.rejects(operator.query("SELECT provisioning.first_admin('issue',$1,$2,NULL,60)", [org, alex]),
    { code: '42883' });
  await assert.rejects(operator.query('UPDATE provisioning.organizations SET invitation_minutes = 60'), { code: '42501' });
  for (const minutes of [4, 61]) {
    await assert.rejects(owner.query('UPDATE provisioning.organizations SET invitation_minutes = $1', [minutes]),
      { code: '23514' });
  }
  await owner.query("ALTER TABLE provisioning.invitation_events ADD CONSTRAINT offline CHECK (action <> 'delivery')");
  await assert.rejects(issue(), { code: '23514' });
  assert.deepEqual(await snapshot(), []);
  await owner.query('ALTER TABLE provisioning.invitation_events DROP CONSTRAINT offline');

  // This database has no customer runtime. Check its actual authority surfaces:
  // no new login, role membership, table privilege or customer state store.
  const authority = async () => (await owner.query(`
    SELECT ARRAY(SELECT rolname::text FROM pg_roles WHERE rolcanlogin ORDER BY rolname) AS logins,
      ARRAY(SELECT roleid::text FROM pg_auth_members WHERE member = 'fixture_operator'::regrole) AS memberships,
      ARRAY(SELECT tablename::text FROM pg_tables WHERE schemaname IN ('public', 'provisioning')
        AND has_table_privilege('fixture_operator', format('%I.%I', schemaname, tablename),
          'SELECT,INSERT,UPDATE,DELETE') ORDER BY tablename) AS accessible,
      ARRAY(SELECT tablename::text FROM pg_tables WHERE schemaname IN ('public', 'provisioning')
        ORDER BY tablename) AS tables
  `)).rows[0];
  const before = await authority();
  assert.deepEqual(before.memberships, []);
  assert.deepEqual(before.accessible, []);
  assert.deepEqual(before.tables, ['events', 'first_admin_invitations', 'invitation_events',
    'invitation_permissions', 'operators', 'organizations', 'test_delivery']);

  // Force both a duplicate and an address change to race the first commit.
  const first = await operator.connect();
  let id: string;
  try {
    await first.query('BEGIN');
    const created = (await first.query(command, ['issue', org, alex, null])).rows[0];
    assert.equal(created.outcome, 'issued');
    id = created.invitation_id;
    const pending = Promise.allSettled([issue(), issue(sam)]);
    const deadline = Date.now() + 10_000;
    while (true) {
      const waiting = await owner.query(`
        SELECT pid FROM pg_stat_activity WHERE usename = 'fixture_operator'
        AND wait_event_type = 'Lock' AND query = $1
      `, [command]);
      if (waiting.rowCount === 2) break;
      assert.ok(Date.now() < deadline, 'expected both invitation requests to block');
      await delay(50);
    }
    await first.query('COMMIT');
    assert.deepEqual(await pending, [
      { status: 'fulfilled', value: { outcome: 'replayed', invitation_id: id } },
      { status: 'fulfilled', value: denied },
    ]);
  } finally {
    first.release(true);
  }

  assert.deepEqual(await authority(), before);
  const original = await snapshot();
  assert.equal(original.length, 1);
  assert.equal(original[0].organization_id, org);
  assert.equal(original[0].id, id);
  assert.equal(original[0].recipient, alex);
  assert.equal(original[0].delivered_to, alex);
  assert.equal(original[0].lifetime, 600);
  assert.equal(original[0].cancelled_at, null);
  assert.deepEqual(await cancel(id), denied);
  await owner.query("INSERT INTO provisioning.invitation_permissions VALUES ('fixture_operator'::regrole, 'cancel')");
  assert.deepEqual(await cancel(id, randomUUID()), denied);
  assert.deepEqual(await cancel(randomUUID()), denied);
  assert.deepEqual(await snapshot(), original);

  // Backdate only the fixture. A retry cannot extend or retarget an expired offer.
  await owner.query(`
    UPDATE provisioning.first_admin_invitations
    SET issued_at = issued_at - interval '11 minutes', expires_at = expires_at - interval '11 minutes';
    UPDATE provisioning.organizations SET invitation_minutes = 5;
  `);
  assert.deepEqual(await issue(), { outcome: 'expired', invitation_id: id });
  assert.deepEqual(await issue(sam, id), denied);
  assert.deepEqual(await cancel(id), { outcome: 'cancelled', invitation_id: id });
  assert.deepEqual(await issue(), denied);
  assert.deepEqual(await issue(sam), denied);

  await owner.query('ALTER TABLE provisioning.test_delivery ADD CONSTRAINT offline CHECK (false) NOT VALID');
  const failed = await issue(sam, id);
  assert.equal(failed.outcome, 'delivery_failed');
  const second = failed.invitation_id;
  assert.notEqual(second, id);
  assert.equal((await snapshot())[1].delivered_to, null);
  await owner.query('ALTER TABLE provisioning.test_delivery DROP CONSTRAINT offline');
  assert.deepEqual(await issue(sam, id), { outcome: 'delivered', invitation_id: second });
  assert.deepEqual(await issue(sam, id), { outcome: 'replayed', invitation_id: second });
  assert.deepEqual(await cancel(id), denied);
  const rows = await snapshot();
  assert.equal(rows.length, 2);
  assert.ok(rows[0].cancelled_at instanceof Date);
  assert.equal(rows[0].recipient, alex);
  assert.equal(rows[1].delivered_to, sam);
  assert.equal(rows[1].lifetime, 300);
  assert.equal(rows[1].cancelled_at, null);
  await owner.query("DELETE FROM provisioning.invitation_permissions WHERE action = 'issue'");
  assert.deepEqual(await issue(sam, id), denied);
  assert.deepEqual(await cancel(second), { outcome: 'cancelled', invitation_id: second });
  await owner.query(`
    UPDATE provisioning.organizations SET invitation_minutes = 60;
    INSERT INTO provisioning.invitation_permissions VALUES ('fixture_operator'::regrole, 'issue');
  `);
  await owner.query('ALTER TABLE provisioning.test_delivery ADD CONSTRAINT offline CHECK (false) NOT VALID');
  const last = await issue(alex, second);
  assert.equal(last.outcome, 'delivery_failed');
  assert.equal((await snapshot())[2].lifetime, 3600);

  await owner.query(`
    ALTER TABLE provisioning.test_delivery DROP CONSTRAINT offline;
    UPDATE provisioning.first_admin_invitations
    SET issued_at = issued_at - interval '61 minutes', expires_at = expires_at - interval '61 minutes'
    WHERE cancelled_at IS NULL;
  `);
  assert.deepEqual(await issue(alex, second), { outcome: 'expired', invitation_id: last.invitation_id });
  assert.equal((await snapshot()).find(row => row.id === last.invitation_id).delivered_to, null);
  assert.deepEqual(await authority(), before);

  const events = (await owner.query(`
    SELECT e.*, o.actor_id AS expected FROM provisioning.invitation_events e
    LEFT JOIN provisioning.operators o USING (login_oid)
  `)).rows;
  for (const e of events) {
    assert.ok(e.expected && e.actor_id === e.expected);
    assert.ok(e.occurred_at instanceof Date);
    assert.equal(e.reason, 'synthetic-onboarding');
    assert.ok(![password, '@'].some(value => JSON.stringify(e).includes(value)));
    if (e.outcome !== 'denied') assert.equal(e.organization_id, org);
  }
  assert.deepEqual(events.filter(e => e.invitation_id === second).map(e => e.action + '/' + e.outcome).sort(),
    ['cancel/cancelled', 'delivery/captured', 'delivery/failed', 'issue/issued', 'issue/replayed', 'issue/replayed']);
  assert.equal(events.filter(e => e.action === 'delivery').length, 4);
  assert.ok(events.some(e => e.action === 'cancel' && e.outcome === 'denied'));
  for (const table of ['invitation_permissions', 'first_admin_invitations', 'invitation_events', 'test_delivery']) {
    await assert.rejects(operator.query('SELECT * FROM provisioning.' + table), { code: '42501' });
    await assert.rejects(operator.query('DELETE FROM provisioning.' + table), { code: '42501' });
  }
}
