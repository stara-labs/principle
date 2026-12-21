import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type pg from 'pg';

const command = 'SELECT * FROM provisioning.first_admin($1, $2, $3, $4)';
const alex = 'alex.lee@firm.example';
const sam = 'sam.chen@firm.example';
const denied = { outcome: 'denied', invitation_id: null };

function invitationActions(owner: pg.Pool, operator: pg.Pool, org: string) {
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
  return { owner, operator, org, issue, cancel, snapshot, authority };
}

type Invitations = ReturnType<typeof invitationActions>;

async function checkMissingPermission({ owner, operator, org, issue, snapshot }: Invitations) {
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
}

async function issueWhileContended({ owner, operator, org, issue }: Invitations) {
  // Force both a duplicate and an address change to race the first commit.
  const first = await operator.connect();
  let pending: Promise<unknown> | undefined;
  try {
    await first.query('BEGIN');
    const created = (await first.query(command, ['issue', org, alex, null])).rows[0];
    assert.equal(created.outcome, 'issued', 'invitations / issued');
    const id = created.invitation_id;
    pending = Promise.allSettled([issue(), issue(sam)]);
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
    return id;
  } finally {
    first.release(true);
    await pending;
  }
}

async function checkOriginalOffer(t: TestContext, actions: Invitations, id: string) {
  const { owner, org, cancel, issue, snapshot } = actions;
  const original = await snapshot();
  assert.equal(original.length, 1, 'invitations / one offer');
  await t.test('invitations / firm binding', () => assert.equal(original[0].organization_id, org));
  await t.test('invitations / offer binding', () => assert.equal(original[0].id, id));
  await t.test('invitations / recipient', () => assert.equal((original[0].recipient) === alex, true));
  await t.test('invitations / delivery target', () => assert.equal((original[0].delivered_to) === alex, true));
  await t.test('invitations / lifetime', () => assert.equal(original[0].lifetime, 600));
  await t.test('invitations / active original', () => assert.equal(original[0].cancelled_at, null));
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
}

async function checkRedelivery(t: TestContext, actions: Invitations, id: string) {
  const { owner, issue, cancel, snapshot } = actions;
  const failed = await issue(sam, id);
  assert.equal(failed.outcome, 'delivery_failed', 'invitations / failed delivery');
  const second = failed.invitation_id;
  await t.test('invitations / distinct replacement', () => assert.notEqual(second, id));
  assert.equal((await snapshot())[1].delivered_to, null);
  await owner.query('ALTER TABLE provisioning.test_delivery DROP CONSTRAINT offline');
  assert.deepEqual(await issue(sam, id), { outcome: 'delivered', invitation_id: second });
  assert.deepEqual(await issue(sam, id), { outcome: 'replayed', invitation_id: second });
  assert.deepEqual(await cancel(id), denied);
  const rows = await snapshot();
  assert.equal(rows.length, 2, 'invitations / two offers');
  assert.ok(rows[0].cancelled_at instanceof Date);
  await t.test('invitations / original address', () => assert.equal((rows[0].recipient) === alex, true));
  await t.test('invitations / corrected address', () => assert.equal((rows[1].delivered_to) === sam, true));
  await t.test('invitations / replacement lifetime', () => assert.equal(rows[1].lifetime, 300));
  await t.test('invitations / active replacement', () => assert.equal(rows[1].cancelled_at, null));
  await owner.query("DELETE FROM provisioning.invitation_permissions WHERE action = 'issue'");
  assert.deepEqual(await issue(sam, id), denied);
  assert.deepEqual(await cancel(second), { outcome: 'cancelled', invitation_id: second });
  await owner.query(`
    UPDATE provisioning.organizations SET invitation_minutes = 60;
    INSERT INTO provisioning.invitation_permissions VALUES ('fixture_operator'::regrole, 'issue');
  `);
  await owner.query('ALTER TABLE provisioning.test_delivery ADD CONSTRAINT offline CHECK (false) NOT VALID');
  const last = await issue(alex, second);
  assert.equal(last.outcome, 'delivery_failed', 'invitations / last failure');
  assert.equal((await snapshot())[2].lifetime, 3600);

  await owner.query(`
    ALTER TABLE provisioning.test_delivery DROP CONSTRAINT offline;
    UPDATE provisioning.first_admin_invitations
    SET issued_at = issued_at - interval '61 minutes', expires_at = expires_at - interval '61 minutes'
    WHERE cancelled_at IS NULL;
  `);
  assert.deepEqual(await issue(alex, second), { outcome: 'expired', invitation_id: last.invitation_id });
  assert.equal((await snapshot()).find(row => row.id === last.invitation_id).delivered_to, null);
  return second;
}

async function checkInvitationHistory(t: TestContext, { owner, operator, org }: Invitations, password: string, second: string) {
  const events = (await owner.query(`
    SELECT e.*, o.actor_id AS expected FROM provisioning.invitation_events e
    LEFT JOIN provisioning.operators o USING (login_oid)
  `)).rows;
  for (const [index, e] of events.entries()) {
    assert.ok(e.expected && e.actor_id === e.expected);
    assert.ok(e.occurred_at instanceof Date);
    await t.test('invitations / reason ' + index, () => assert.equal(e.reason, 'synthetic-onboarding'));
    assert.ok(![password, '@'].some(value => JSON.stringify(e).includes(value)));
    if (e.outcome !== 'denied') assert.equal(e.organization_id, org);
  }
  await t.test('invitations / replacement events', () => assert.deepEqual(events.filter(e => e.invitation_id === second).map(e => e.action + '/' + e.outcome).sort(),
    ['cancel/cancelled', 'delivery/captured', 'delivery/failed', 'issue/issued', 'issue/replayed', 'issue/replayed']));
  await t.test('invitations / delivery event count', () => assert.equal(events.filter(e => e.action === 'delivery').length, 4));
  assert.ok(events.some(e => e.action === 'cancel' && e.outcome === 'denied'));
  for (const table of ['invitation_permissions', 'first_admin_invitations', 'invitation_events', 'test_delivery']) {
    await assert.rejects(operator.query('SELECT * FROM provisioning.' + table), { code: '42501' });
    await assert.rejects(operator.query('DELETE FROM provisioning.' + table), { code: '42501' });
  }
}

async function checkInvitations(t: TestContext, owner: pg.Pool, operator: pg.Pool, org: string, password: string) {
  const sql = await readFile(new URL('../fixtures/operator/first-admin.sql', import.meta.url), 'utf8');
  await owner.query(`SET ROLE fixture_owner; ${sql} RESET ROLE;`);
  const actions = invitationActions(owner, operator, org);
  await checkMissingPermission(actions);
  const { authority } = actions;
  const before = await authority();
  await t.test('invitations / no memberships', () => assert.deepEqual(before.memberships, []));
  await t.test('invitations / no direct access', () => assert.deepEqual(before.accessible, []));
  await t.test('invitations / table inventory', () => assert.deepEqual(before.tables, ['events', 'first_admin_invitations', 'invitation_events',
    'invitation_permissions', 'operators', 'organizations', 'test_delivery']));

  const id = await issueWhileContended(actions);
  assert.deepEqual(await authority(), before);
  await checkOriginalOffer(t, actions, id);
  const replacement = await checkRedelivery(t, actions, id);
  assert.deepEqual(await authority(), before);
  await checkInvitationHistory(t, actions, password, replacement);
}

export { checkInvitations };
