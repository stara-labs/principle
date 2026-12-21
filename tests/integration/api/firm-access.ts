import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

import { checkAudit } from './audit.ts';
import { checkIdentity } from './identity.ts';
const command = 'SELECT * FROM firm_access.provision($1)';
const denied = { outcome: 'denied', organization_id: null, invitation_id: null };

function firmFixture(db: pg.Pool, connectionString: string) {
  const url = new URL(connectionString);
  url.username = 'individual_operator';
  url.password = randomUUID();
  const operator = new pg.Pool({ connectionString: url.href });
  const actor = randomUUID();
  const partner = randomUUID();
  const approval = randomUUID();
  const issue = async (key = approval) => (await operator.query(command, [key])).rows[0];
  const rows = async (table: string) => (await db.query('SELECT * FROM firm_access.' + table)).rows;
  const recipient = 'Case+one@work.example';
  const approve = (id: string, email: string, previous: string | null = null) =>
    db.query(`INSERT INTO firm_access.approvals
      (id, partner_id, administrator_name, work_email, replaces)
      VALUES ($1, $2, 'Example Person', $3, $4)`, [id, partner, email, previous]);
  const grants = async () => (await db.query(`
    SELECT roleid, member FROM pg_auth_members WHERE member = 'individual_operator'::regrole
  `)).rows;
  return { db, operator, password: url.password, actor, issue, rows, recipient, approve, approval, grants };
}

type FirmFixture = ReturnType<typeof firmFixture>;

async function checkAuthorizationAndRollback(fixture: FirmFixture) {
  const { db, operator, password, actor, issue, rows, recipient, approve, approval, grants } = fixture;
  const sql = await readFile(new URL('../../../deploy/database/migrations/003-staff-invitations/firm-access.sql', import.meta.url), 'utf8');
  await db.query(`
    CREATE ROLE access_owner NOLOGIN;
    GRANT CREATE ON DATABASE principle_integration TO access_owner;
    CREATE ROLE individual_operator LOGIN PASSWORD '${password}';
    SET ROLE access_owner;
    ${sql}
    RESET ROLE;
  `);
  await assert.rejects(issue(), { code: '42501' });
  await db.query(`
    GRANT USAGE ON SCHEMA firm_access TO individual_operator;
    GRANT EXECUTE ON FUNCTION firm_access.provision(uuid) TO individual_operator;
  `);
  await assert.rejects(approve(approval, 'first@work.example\nsecond@work.example'), { code: '23514' });
  await approve(approval, recipient);
  assert.deepEqual(await issue(), denied);
  assert.deepEqual(await grants(), []);
  await db.query(`INSERT INTO firm_access.operators VALUES ('individual_operator'::regrole,
    'individual_operator', $1, 'Operator One', 'operator@principle.example')`, [actor]);
  assert.deepEqual(await issue(randomUUID()), denied);
  for (const table of ['approvals', 'organizations', 'invitations', 'operators', 'events']) {
    await assert.rejects(operator.query('SELECT * FROM firm_access.' + table), { code: '42501' });
    await assert.rejects(operator.query('INSERT INTO firm_access.' + table + ' DEFAULT VALUES'), { code: '42501' });
    await assert.rejects(operator.query('DELETE FROM firm_access.' + table), { code: '42501' });
  }
  await db.query('ALTER TABLE firm_access.invitations ADD CONSTRAINT fault CHECK (false)');
  assert.deepEqual(await issue(), { ...denied, outcome: 'failed' });
  assert.equal((await rows('organizations')).length, 0);
  await db.query('ALTER TABLE firm_access.invitations DROP CONSTRAINT fault');
  await db.query("ALTER TABLE firm_access.events ADD CONSTRAINT fault CHECK (outcome <> 'created')");
  await assert.rejects(issue(), { code: '23514' });
  assert.equal((await rows('organizations')).length, 0);
  assert.equal((await rows('invitations')).length, 0);
  await db.query('ALTER TABLE firm_access.events DROP CONSTRAINT fault');
}

async function checkConcurrentCreation(t: TestContext, { issue, rows, recipient, actor }: FirmFixture) {
  const results = await Promise.all(Array.from({ length: 8 }, () => issue()));
  const created = results.find(result => result.outcome === 'created');
  assert.ok(created?.organization_id && created.invitation_id);
  await t.test('firm-access / seven replays', () => assert.equal(results.filter(result => result.outcome === 'replayed').length, 7));
  for (const [index, result] of results.entries()) {
    await t.test('firm-access / stable result ' + index, () => assert.deepEqual(result, { ...created, outcome: result.outcome }));
  }
  assert.equal((await rows('organizations')).length, 1);
  const [invite] = await rows('invitations');
  assert.ok(invite, 'firm-access / invite record');
  await t.test('firm-access / exact work address', () => assert.equal((invite.work_email) === recipient, true));
  await t.test('firm-access / administrator name', () => assert.equal(invite.administrator_name, 'Example Person'));
  await t.test('firm-access / approved lifetime', () => assert.equal(invite.expires_at - invite.issued_at, 600_000));
  await t.test('firm-access / invitation reference', () => assert.equal(invite.id, created.invitation_id));
  await t.test('firm-access / firm reference', () => assert.equal(invite.organization_id, created.organization_id));
  await t.test('firm-access / initially pending', () => assert.equal(invite.cancelled_at, null));
  const events = await rows('events');
  assert.equal(events.length, 11, 'firm-access / event count');
  await t.test('firm-access / denied events', () => assert.equal(events.filter(event => event.outcome === 'denied').length, 2));
  await t.test('firm-access / failed events', () => assert.equal(events.filter(event => event.outcome === 'failed').length, 1));
  await t.test('firm-access / recipient privacy', () => assert.equal(JSON.stringify(events).includes(recipient), false));
  const receipt = events.find(event => event.outcome === 'created');
  assert.ok(receipt, 'firm-access / receipt record');
  await t.test('firm-access / operator identity', () => assert.equal(receipt.actor_id, actor));
  await t.test('firm-access / operator address', () => assert.equal((receipt.operator_email) === 'operator@principle.example', true));
  await t.test('firm-access / receipt invitation', () => assert.equal(receipt.invitation_id, invite.id));
  await t.test('firm-access / receipt lifetime', () => assert.equal(receipt.lifetime_minutes, 10));
  return { created, invite };
}

async function checkReplacement(t: TestContext, fixture: FirmFixture,
  { created, invite }: Awaited<ReturnType<typeof checkConcurrentCreation>>) {
  const { db, issue, approve, rows, recipient, grants } = fixture;
  await db.query("UPDATE firm_access.invitations SET issued_at = now() - interval '20 minutes', expires_at = now() - interval '10 minutes'");
  assert.deepEqual(await issue(), denied);
  const next = randomUUID();
  await db.query('UPDATE firm_access.approvals SET retired = true');
  const stale = randomUUID();
  await approve(stale, 'other@work.example', randomUUID());
  assert.deepEqual(await issue(stale), denied);
  await db.query('UPDATE firm_access.approvals SET retired = true');
  await db.query('UPDATE firm_access.organizations SET invitation_minutes = 5');
  await approve(next, 'other@work.example', invite.id);
  assert.deepEqual(await issue(), denied);
  await db.query("ALTER TABLE firm_access.events ADD CONSTRAINT fault CHECK (outcome <> 'replaced')");
  await assert.rejects(issue(next), { code: '23514' });
  assert.equal((await rows('invitations'))[0].cancelled_at, null);
  await db.query('ALTER TABLE firm_access.events DROP CONSTRAINT fault');
  const replacement = await issue(next);
  assert.equal(replacement.outcome, 'replaced', 'firm-access / replacement');
  await t.test('firm-access / same firm', () => assert.equal(replacement.organization_id, created.organization_id));
  const invitations = await rows('invitations');
  assert.equal(invitations.length, 2, 'firm-access / two records');
  const original = invitations.find(row => row.id === invite.id);
  assert.ok(original, 'firm-access / original record');
  assert.ok(original.cancelled_at);
  await t.test('firm-access / original recipient', () => assert.equal((original.work_email) === recipient, true));
  const active = invitations.find(row => !row.cancelled_at);
  assert.ok(active, 'firm-access / active record');
  await t.test('firm-access / corrected recipient', () => assert.equal((active.work_email) === 'other@work.example', true));
  await t.test('firm-access / new lifetime', () => assert.equal(active.expires_at - active.issued_at, 300_000));
  const replaced = (await rows('events')).find(event => event.outcome === 'replaced');
  assert.ok(replaced, 'firm-access / replaced record');
  await t.test('firm-access / cancelled reference', () => assert.equal(replaced.cancelled_invitation_id, invite.id));
  await t.test('firm-access / replacement reference', () => assert.equal(replaced.invitation_id, active.id));
  assert.deepEqual(await grants(), []);
  assert.deepEqual((await db.query(`
    SELECT tablename FROM pg_tables WHERE schemaname = 'firm_access' ORDER BY tablename
  `)).rows.map(row => row.tablename), ['approvals', 'events', 'invitations', 'operators', 'organizations']);
  assert.deepEqual(await issue(next), { ...replacement, outcome: 'replayed' });
  return { active, next };
}

async function checkFirmAccess(t: TestContext, db: pg.Pool, connectionString: string) {
  const fixture = firmFixture(db, connectionString);
  const { operator, issue } = fixture;
  try {
    await checkAuthorizationAndRollback(fixture);
    const creation = await checkConcurrentCreation(t, fixture);
    const { active, next } = await checkReplacement(t, fixture, creation);
    await checkAudit(t, db, connectionString);
    await checkIdentity(t, db, operator, connectionString, active);
    await db.query('DELETE FROM firm_access.operators');
    assert.deepEqual(await issue(next), denied);
  } finally {
    await operator.end();
  }
}

export { checkFirmAccess };
