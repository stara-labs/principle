import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mock } from 'node:test';
import type pg from 'pg';
import { activateFirstAdmin, type AccountReader } from '../../../apps/api/src/identity.ts';

type Account = NonNullable<Awaited<ReturnType<AccountReader>>>;

async function expectLostReply(t: TestContext, service: pg.Pool,
  accept: (proof: string) => ReturnType<typeof activateFirstAdmin>, token: string) {
  // Drop the acknowledgement only after the real autocommit statement succeeds.
  // Keep query arguments, credentials and session material out of test evidence.
  let writes = 0;
  let committed = false;
  let queriesAfterLoss = 0;
  const query = service.query.bind(service);
  const transport = mock.method(service, 'query', async (sql: string, values: unknown[]) => {
    if (committed) queriesAfterLoss++;
    // The context read mentions the signature in to_regprocedure. Only
    // intercept the statement that actually creates a membership.
    if (!sql.trimStart().startsWith('SELECT firm_access.activate(')) return query(sql, values);
    writes++;
    const result = await query(sql, values);
    committed = Boolean(result.rows[0]?.membership);
    throw new Error('Synthetic response loss');
  });
  try {
    assert.ok(await accept(token) === null, 'activation-handoff / lost acknowledgement grants no access');
  } finally {
    transport.mock.restore();
    transport.mock.resetCalls();
  }
  await t.test('activation-handoff / committed despite lost reply', () => assert.equal(committed, true));
  await t.test('activation-handoff / single write', () => assert.equal(writes, 1));
  await t.test('activation-handoff / no query after loss', () => assert.equal(queriesAfterLoss, 0));
}

async function committedReceipt(db: pg.Pool, account: Account, firm: string, invite: string, approval: string) {
  const count = async (table: string) => (await db.query(
    'SELECT FROM firm_access.' + table + ' WHERE organization_id = $1', [firm])).rowCount;
  for (const table of ['invitations', 'identities', 'memberships', 'sessions']) {
    assert.equal(await count(table), 1, 'activation-handoff / one record in ' + table);
  }
  const { rows } = await db.query(`
    SELECT e.receipt_id, m.id AS membership_id, p.id AS identity_id, s.started_at,
      s.xmin::text AS session_version
    FROM firm_access.invitations i
    JOIN firm_access.memberships m ON m.organization_id = i.organization_id AND m.invitation_id = i.id
    JOIN firm_access.identities p ON p.organization_id = m.organization_id AND p.id = m.identity_id
    JOIN firm_access.sessions s ON s.organization_id = m.organization_id AND s.membership_id = m.id
    JOIN protected_audit.events e ON e.organization_id = m.organization_id AND e.actor_id = m.id
    WHERE i.organization_id = $1 AND i.id = $2 AND i.approval_id = $3
      AND i.consumed_at = s.started_at AND i.cancelled_at IS NULL AND m.active AND m.role = 'administrator'
      AND p.issuer = $4 AND p.tenant = $5 AND p.subject = $6 AND p.verified_email = i.work_email
      AND s.idle_until = s.started_at + interval '1 hour' AND s.hard_until = s.started_at + interval '8 hours'
      AND e.invitation_id = i.id AND e.actor_role = m.role AND e.verified_email = i.work_email
      AND e.source = 'firm_access.activate' AND e.outcome = 'activated'
      AND e.action = 'invitation.accept_activate_and_start_session'`,
  [firm, invite, approval, 'https://securetoken.google.com/' + account.project, account.tenant, account.subject]);
  assert.equal(rows.length, 1, 'activation-handoff / one receipt for the activated membership');
  assert.equal((await db.query(`SELECT FROM protected_audit.events
    WHERE organization_id = $1 AND outcome = 'activated'`, [firm])).rowCount, 1, 'activation-handoff / one durable activation event');
  return rows[0];
}

// A new firm shares its recipient and provider subject with existing firms.
// Only the disposable database owner inspects the durable result.
async function checkActivationHandoff(t: TestContext, db: pg.Pool, operator: pg.Pool, service: pg.Pool,
  account: Account, token: string, passwordOnly: string) {
  const approval = randomUUID();
  await db.query(`INSERT INTO firm_access.approvals (id, partner_id, administrator_name, work_email)
    VALUES ($1, gen_random_uuid(), 'Synthetic Administrator', $2)`, [approval, account.email]);
  const provision = async () => (await operator.query(
    'SELECT * FROM firm_access.provision($1)', [approval])).rows[0];
  const { outcome, organization_id: firm, invitation_id: invite } = await provision();
  assert.equal(outcome, 'created', 'activation-handoff / new firm');
  await db.query('INSERT INTO firm_access.identity_tenants VALUES ($1, $2, $3)',
    [firm, account.project, account.tenant]);

  let enabled = false;
  let reads = 0;
  const read: AccountReader = async key => {
    reads++;
    if (key.project !== account.project || key.tenant !== account.tenant || key.subject !== account.subject) return null;
    return { ...account, disabled: !enabled };
  };
  const accept = (proof: string) => activateFirstAdmin(service, firm, invite, proof, read);
  assert.ok(await accept(passwordOnly) === null, 'activation-handoff / incomplete MFA');
  await t.test('activation-handoff / password skips account lookup', () => assert.equal(reads, 0));
  assert.ok(await accept(token) === null, 'activation-handoff / disabled identity');
  await t.test('activation-handoff / disabled account checked once', () => assert.equal(reads, 1));

  enabled = true;
  await expectLostReply(t, service, accept, token);
  await t.test('activation-handoff / fresh account recheck', () => assert.equal(reads, 2));

  // Within this disposable run, a replacement or update in a later transaction
  // changes xmin. Compare that version without selecting session material.
  const receipt = await committedReceipt(db, account, firm, invite, approval);
  // Independent replay probes only. The caller never retries an uncertain write.
  assert.ok(await accept(token) === null, 'activation-handoff / no access from replay');
  assert.equal((await provision()).outcome, 'denied');
  assert.deepEqual(await committedReceipt(db, account, firm, invite, approval), receipt);
}

export { checkActivationHandoff };
