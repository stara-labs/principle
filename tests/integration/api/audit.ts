import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

function auditFixture(db: pg.Pool, connectionString: string) {
  const login = (name: string) => {
    const url = new URL(connectionString);
    url.username = name;
    url.password = randomUUID();
    return { password: url.password, pool: new pg.Pool({ connectionString: url.href }) };
  };
  const operator = login('audit_operator');
  const admin = login('firm_admin');
  const actor = randomUUID();
  const email = 'operator@work.example';
  const approve = async () => {
    const id = randomUUID();
    await db.query(`INSERT INTO firm_access.approvals
      (id, partner_id, administrator_name, work_email)
      VALUES ($1, gen_random_uuid(), 'Private Name', 'private@firm.example')`, [id]);
    return id;
  };
  const issue = async (id: string) =>
    (await operator.pool.query('SELECT * FROM firm_access.provision($1)', [id])).rows[0];
  const history = async () => (await db.query('SELECT * FROM protected_audit.events')).rows;
  const failure = async (id: string) => assert.rejects(issue(id), (error: pg.DatabaseError) => {
    assert.equal(error.message, 'protected audit write failed');
    assert.equal(error.detail, undefined);
    assert.doesNotMatch(JSON.stringify(error), /private@|operator@|credential/);
    return true;
  });
  return { db, operator, admin, actor, email, approve, issue, history, failure };
}

type AuditFixture = ReturnType<typeof auditFixture>;

async function checkCreation(t: TestContext, fixture: AuditFixture) {
  const { db, actor, email, operator, admin, approve, issue, history } = fixture;
  const migration = await readFile(new URL('../../../deploy/database/migrations/003-staff-invitations/audit.sql', import.meta.url), 'utf8');
  await db.query(`
    CREATE ROLE audit_owner NOLOGIN;
    GRANT CREATE ON DATABASE principle_integration TO audit_owner;
    GRANT USAGE ON SCHEMA firm_access TO audit_owner;
    GRANT TRIGGER, SELECT (outcome) ON firm_access.events TO audit_owner;
    GRANT REFERENCES (id), SELECT (id, partner_id) ON firm_access.organizations TO audit_owner;
    GRANT SELECT (id, organization_id, approval_id, cancelled_at) ON firm_access.invitations TO audit_owner;
    GRANT SELECT (id, partner_id, retired, replaces) ON firm_access.approvals TO audit_owner;
    GRANT SELECT (login_oid, login_name, actor_id, verified_email) ON firm_access.operators TO audit_owner;
    SET ROLE audit_owner;
    ${migration}
    RESET ROLE;
    REVOKE TRIGGER, SELECT (outcome) ON firm_access.events FROM audit_owner;
    REVOKE CREATE ON DATABASE principle_integration FROM audit_owner;
    CREATE ROLE audit_operator LOGIN PASSWORD '${operator.password}';
    CREATE ROLE firm_admin LOGIN PASSWORD '${admin.password}';
    GRANT USAGE ON SCHEMA firm_access TO audit_operator;
    GRANT EXECUTE ON FUNCTION firm_access.provision(uuid) TO audit_operator;
  `);
  await db.query(`INSERT INTO firm_access.operators VALUES
    ('audit_operator'::regrole, 'audit_operator', $1, 'Operator', $2)`, [actor, email]);
  const first = await approve();
  const created = await issue(first);
  assert.equal(created.outcome, 'created', 'audit / creation');
  const [event] = await history();
  const receipt = (await db.query('SELECT id FROM firm_access.events WHERE approval_id = $1', [first])).rows[0];
  assert.ok(event, 'audit / protected creation event');
  assert.ok(receipt, 'audit / creation receipt');
  assert.ok(event.occurred_at instanceof Date);
  await t.test('audit / receipt fields', () => assert.deepEqual(event, {
    receipt_id: receipt.id, occurred_at: event.occurred_at,
    organization_id: created.organization_id, invitation_id: created.invitation_id,
    cancelled_invitation_id: null, actor_id: actor, verified_email: email, actor_role: 'provisioning_operator',
    source: 'firm_access.provision', action: 'organization.provision_and_invite',
    reason: 'initial_administrator_onboarding', outcome: 'created',
  }));
  return { first, created, event };
}

type Creation = Awaited<ReturnType<typeof checkCreation>>;

async function checkAuditPermissions({ db, admin, operator }: AuditFixture) {
  // Even with schema visibility, neither application login can modify or read evidence.
  await db.query('GRANT USAGE ON SCHEMA protected_audit TO firm_admin, audit_operator, access_owner');
  for (const client of [admin.pool, operator.pool]) {
    for (const sql of [
      'SELECT * FROM protected_audit.events',
      'INSERT INTO protected_audit.events DEFAULT VALUES',
      "UPDATE protected_audit.events SET outcome = 'replayed'",
      'DELETE FROM protected_audit.events',
      'TRUNCATE protected_audit.events',
      'SELECT protected_audit.record_provisioning()',
      'INSERT INTO firm_access.events DEFAULT VALUES',
      'SET ROLE audit_owner',
    ]) await assert.rejects(client.query(sql), { code: '42501' });
  }
  assert.equal((await db.query(`SELECT has_table_privilege(
    'access_owner', 'protected_audit.events', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') AS allowed`)).rows[0].allowed, false);
}

async function checkReceiptRollback(fixture: AuditFixture, { created, event }: Creation) {
  const { db, approve, failure, actor, history } = fixture;
  // Corrupt the source before the writer to challenge the firm/resource binding.
  const second = await approve();
  await db.query(`
    CREATE FUNCTION public.swap_firm() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      NEW.organization_id := '${created.organization_id}';
      RETURN NEW;
    END $$;
    CREATE TRIGGER swap BEFORE INSERT ON firm_access.events FOR EACH ROW EXECUTE FUNCTION public.swap_firm();
  `);
  await failure(second);
  await db.query('DROP TRIGGER swap ON firm_access.events');
  await db.query("UPDATE firm_access.operators SET verified_email = 'credential' WHERE actor_id = $1", [actor]);
  await failure(second);
  await db.query("UPDATE firm_access.operators SET verified_email = 'new@work.example' WHERE actor_id = $1", [actor]);
  await db.query('ALTER TABLE protected_audit.events ADD CONSTRAINT unavailable CHECK (false) NOT VALID');
  await failure(second);
  assert.deepEqual(await history(), [event]);
  for (const sql of [
    'SELECT FROM firm_access.events WHERE approval_id = $1',
    'SELECT FROM firm_access.invitations WHERE approval_id = $1',
    'SELECT FROM firm_access.organizations JOIN firm_access.approvals USING (partner_id) WHERE approvals.id = $1',
  ]) assert.equal((await db.query(sql, [second])).rowCount, 0);
  await db.query('ALTER TABLE protected_audit.events DROP CONSTRAINT unavailable');
  return second;
}

async function checkReplacementAndReplay(t: TestContext, fixture: AuditFixture, creation: Creation, second: string) {
  const { db, actor, issue, history } = fixture;
  const { created, event, first } = creation;
  const other = await issue(second);
  assert.equal(other.outcome, 'created', 'audit / second creation');
  await t.test('audit / distinct organization', () => assert.notEqual(other.organization_id, created.organization_id));
  assert.equal((await issue(first)).outcome, 'replayed');
  await db.query('UPDATE firm_access.approvals SET retired = true WHERE id = $1', [first]);
  const next = randomUUID();
  await db.query(`INSERT INTO firm_access.approvals
    (id, partner_id, administrator_name, work_email, replaces)
    SELECT $1, partner_id, administrator_name, work_email, $2 FROM firm_access.approvals WHERE id = $3`,
    [next, created.invitation_id, first]);
  const replacement = await issue(next);
  assert.equal(replacement.outcome, 'replaced', 'audit / replacement outcome');
  await db.query('DELETE FROM firm_access.operators WHERE actor_id = $1', [actor]);
  await db.query('DELETE FROM firm_access.events WHERE actor_id = $1', [actor]);
  const events = await history();
  assert.equal(events.length, 4, 'audit / event count');
  const replaced = events.find(row => row.outcome === 'replaced');
  assert.ok(replaced, 'audit / replacement receipt');
  await t.test('audit / retired invitation', () => assert.equal(replaced.cancelled_invitation_id, created.invitation_id));
  await t.test('audit / new invitation', () => assert.equal(replaced.invitation_id, replacement.invitation_id));
  await t.test('audit / replacement firm', () => assert.equal(replaced.organization_id, created.organization_id));
  await t.test('audit / original receipt', () => assert.deepEqual(events.find(row => row.receipt_id === event.receipt_id), event));
  const replay = events.find(row => row.outcome === 'replayed');
  assert.ok(replay, 'audit / replay receipt');
  await t.test('audit / replay actor', () => assert.equal(replay.actor_id, actor));
  await t.test('audit / verified replay address', () => assert.equal((replay.verified_email) === 'new@work.example', true));
  await t.test('audit / original invitation reference', () => assert.equal(replay.invitation_id, created.invitation_id));
  await t.test('audit / second firm evidence', () => assert.equal(events.find(row => row.organization_id === other.organization_id).invitation_id, other.invitation_id));
}

// Runs after the private firm-access migration in the disposable cluster.
async function checkAudit(t: TestContext, db: pg.Pool, connectionString: string) {
  const fixture = auditFixture(db, connectionString);
  try {
    const creation = await checkCreation(t, fixture);
    await checkAuditPermissions(fixture);
    const second = await checkReceiptRollback(fixture, creation);
    await checkReplacementAndReplay(t, fixture, creation, second);
  } finally {
    await Promise.all([fixture.operator.pool.end(), fixture.admin.pool.end()]);
  }
}

export { checkAudit };
