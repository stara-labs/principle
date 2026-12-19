import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type pg from 'pg';
import { activateFirstAdmin, verifyFirstAdmin, type AccountReader } from '../../../apps/api/private/identity.ts';

export async function checkActivation(t: TestContext, db: pg.Pool, operator: pg.Pool, service: pg.Pool,
  readAccount: AccountReader, issuedAt: number,
  a: { id: string; organization_id: string; work_email: string },
  b: { invitation_id: string; organization_id: string }, valid: string, other: string, forwarded: string, passwordOnly: string) {
  const migration = await readFile(new URL('../../../deploy/database/migrations/003-staff-invitations/activation.sql', import.meta.url), 'utf8');
  const firm = b.organization_id;
  const invite = b.invitation_id;
  const accept = (token = other, org = firm, id = invite) => activateFirstAdmin(service, org, id, token, readAccount);
  const denied = async (...args: Parameters<typeof accept>) => assert.ok((await accept(...args)) === null);
  const rows = async (sql: string) => (await db.query(sql)).rows;
  const empty = async () => {
    for (const table of ['identities', 'memberships', 'sessions']) {
      assert.equal((await rows('SELECT FROM firm_access.' + table)).length, 0);
    }
    assert.equal((await rows('SELECT FROM firm_access.invitations WHERE consumed_at IS NOT NULL')).length, 0);
    assert.equal((await rows("SELECT FROM protected_audit.events WHERE outcome = 'activated'")).length, 0);
  };
  await db.query(`SET ROLE access_owner; ${migration} RESET ROLE;`);
  await denied();
  const command = 'firm_access.activate(uuid,uuid,uuid,text,text,text,text,bigint,bytea)';
  assert.equal((await service.query("SELECT has_function_privilege($1, 'EXECUTE') AS allowed",
    [command])).rows[0].allowed, false);
  await db.query('GRANT EXECUTE ON FUNCTION ' + command + ' TO identity_reader');
  await denied(); // No protected writer yet.
  await empty();
  const audit = await readFile(new URL('../../../deploy/database/migrations/003-staff-invitations/activation-audit.sql', import.meta.url), 'utf8');
  await db.query(`
    GRANT SELECT (organization_id, id, identity_id, invitation_id, active, role)
      ON firm_access.memberships TO audit_owner;
    GRANT SELECT (organization_id, id, verified_email) ON firm_access.identities TO audit_owner;
    GRANT SELECT (organization_id, membership_id, started_at) ON firm_access.sessions TO audit_owner;
    GRANT SELECT (consumed_at, work_email) ON firm_access.invitations TO audit_owner;
    SET ROLE audit_owner;
    ${audit}
    RESET ROLE;
    GRANT EXECUTE ON FUNCTION protected_audit.record_activation(uuid) TO access_owner;
  `);
  await assert.rejects(service.query('SELECT * FROM firm_access.sessions'), { code: '42501' });
  await assert.rejects(service.query('DELETE FROM protected_audit.events'), { code: '42501' });
  // An earlier successful observation must never authorize a later activation.
  const invitations = await rows('SELECT * FROM firm_access.invitations ORDER BY id');
  for (const change of [{ disabled: true }, { validAfterSeconds: issuedAt }]) {
    let changed = false;
    const current: AccountReader = async (key, signal) => {
      const record = await readAccount(key, signal);
      return changed && record ? { ...record, ...change } : record;
    };
    assert.ok(await verifyFirstAdmin(service, firm, invite, other, current));
    changed = true;
    assert.ok(await activateFirstAdmin(service, firm, invite, other, current) === null);
    await empty();
    assert.deepEqual(await rows('SELECT * FROM firm_access.invitations ORDER BY id'), invitations);
  }
  assert.ok(await activateFirstAdmin(service, firm, invite, other, async () => null) === null);
  await empty();
  // A forwarded invitation with valid MFA in the correct tenant still requires the exact recipient.
  await denied(forwarded, a.organization_id, a.id);
  await denied(valid, a.organization_id, randomUUID());
  await denied(valid);
  await denied(passwordOnly, a.organization_id, a.id);
  await denied(other, a.organization_id);
  await denied('invalid');
  await empty();

  // The verifier sees committed state while the writer holds a conflicting lock.
  // Commit the change only once all contenders have reached the activation SQL.
  const contend = async (mutation: string, count = 1, params = [firm]) => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query(mutation, params);
      const attempts = Promise.all(Array.from({ length: count }, () => accept()));
      for (let i = 0; ; i++) {
        const waiting = await rows(`SELECT FROM pg_stat_activity WHERE usename = 'identity_reader'
          AND wait_event_type = 'Lock' AND query LIKE '%firm_access.activate(%'`);
        if (waiting.length === count) break;
        assert.ok(i < 250, 'activation must wait for the current rows');
        await delay(20);
      }
      await client.query('COMMIT');
      return await attempts;
    } finally {
      client.release(true);
    }
  };
  const changeEmail = `WITH changed AS (
      UPDATE firm_access.invitations SET work_email = $2 WHERE organization_id = $1 RETURNING approval_id
    ) UPDATE firm_access.approvals SET work_email = $2 WHERE id IN (SELECT approval_id FROM changed)`;
  assert.ok((await contend(changeEmail, 1, [firm, 'changed@work.example'])).every(value => value === null));
  await empty();
  await db.query(changeEmail, [firm, a.work_email]);
  for (const [mutation, reset] of [
    ['UPDATE firm_access.organizations SET active = false WHERE id = $1',
      'UPDATE firm_access.organizations SET active = true WHERE id = $1'],
    ["UPDATE firm_access.identity_tenants SET tenant = 'changed' WHERE organization_id = $1",
      "UPDATE firm_access.identity_tenants SET tenant = 'tenant-b' WHERE organization_id = $1"],
    ['UPDATE firm_access.approvals SET retired = true WHERE partner_id = (SELECT partner_id FROM firm_access.organizations WHERE id = $1)',
      'UPDATE firm_access.approvals SET retired = false WHERE partner_id = (SELECT partner_id FROM firm_access.organizations WHERE id = $1)'],
    ['UPDATE firm_access.invitations SET cancelled_at = now() WHERE organization_id = $1',
      'UPDATE firm_access.invitations SET cancelled_at = NULL WHERE organization_id = $1'],
    ["UPDATE firm_access.invitations SET issued_at = now() - interval '1 hour', expires_at = now() WHERE organization_id = $1",
      "UPDATE firm_access.invitations SET issued_at = now(), expires_at = now() + interval '5 minutes' WHERE organization_id = $1"],
  ]) {
    assert.ok((await contend(mutation)).every(value => value === null));
    await denied();
    await empty();
    await db.query(reset, [firm]);
  }
  for (const table of ['firm_access.sessions', 'protected_audit.events']) {
    await db.query('ALTER TABLE ' + table + ' ADD CONSTRAINT unavailable CHECK (false) NOT VALID');
    await denied();
    await empty();
    await db.query('ALTER TABLE ' + table + ' DROP CONSTRAINT unavailable');
  }

  const results = await contend('SELECT FROM firm_access.organizations WHERE id = $1 FOR UPDATE', 6);
  const winner = results.find(Boolean);
  assert.ok(winner);
  await t.test('activation / one winner', () => assert.equal(results.filter(Boolean).length, 1));
  await denied();
  await t.test('activation / only intended invitation consumed', async () => assert.deepEqual(await rows('SELECT id FROM firm_access.invitations WHERE consumed_at IS NOT NULL'), [{ id: invite }]));
  await t.test('activation / scoped identity', async () => assert.deepEqual(await rows(`SELECT organization_id, issuer, tenant, subject FROM firm_access.identities`),
    [{ organization_id: firm, issuer: 'https://securetoken.google.com/example-project', tenant: 'tenant-b', subject: 'same-subject' }]));
  await t.test('activation / one active administrator', async () => assert.deepEqual(await rows('SELECT organization_id, id, role, active FROM firm_access.memberships'),
    [{ organization_id: firm, id: winner.membershipId, role: 'administrator', active: true }]));
  await t.test('activation / winning firm', () => assert.equal(winner.organizationId, firm));
  await t.test('activation / session token length', () => assert.equal(winner.sessionToken.length, 43));
  await t.test('activation / server session', async () => assert.deepEqual(await rows(`SELECT organization_id, membership_id, token_hash,
    idle_until - started_at = interval '1 hour' AND hard_until - started_at = interval '8 hours' AS limits
    FROM firm_access.sessions`), [{ organization_id: firm, membership_id: winner.membershipId,
    token_hash: createHash('sha256').update(winner.sessionToken).digest(), limits: true }]));
  const events = await rows("SELECT * FROM protected_audit.events WHERE outcome = 'activated'");
  await t.test('activation / one receipt', () => assert.equal(events.length, 1));
  const [event] = events;
  await t.test('activation / protected receipt schema', () => assert.deepEqual(event, {
    receipt_id: event.receipt_id, occurred_at: event.occurred_at, organization_id: firm,
    invitation_id: invite, cancelled_invitation_id: null, actor_id: winner.membershipId,
    verified_email: a.work_email, actor_role: 'administrator', source: 'firm_access.activate',
    action: 'invitation.accept_activate_and_start_session', reason: 'initial_administrator_onboarding',
    outcome: 'activated',
  }));
  const [{ approval_id }] = (await db.query('SELECT approval_id FROM firm_access.invitations WHERE id = $1', [invite])).rows;
  const issue = async (id: string) => (await operator.query('SELECT * FROM firm_access.provision($1)', [id])).rows[0];
  assert.equal((await issue(approval_id)).outcome, 'denied');
  await db.query('UPDATE firm_access.approvals SET retired = true WHERE id = $1', [approval_id]);
  const next = randomUUID();
  await db.query(`INSERT INTO firm_access.approvals (id, partner_id, administrator_name, work_email, replaces)
    SELECT $1, partner_id, administrator_name, work_email, $2 FROM firm_access.approvals WHERE id = $3`,
    [next, invite, approval_id]);
  assert.equal((await issue(next)).outcome, 'denied');

  // A second tenant has the same address and subject. Reuse only its own exact identity.
  const existing = randomUUID();
  await db.query(`INSERT INTO firm_access.identities (id, organization_id, issuer, tenant, subject, verified_email)
    VALUES ($1, $2, 'https://securetoken.google.com/example-project', 'tenant-a', 'same-subject', 'unmatched@work.example')`,
    [existing, a.organization_id]);
  await denied(valid, a.organization_id, a.id);
  await db.query('UPDATE firm_access.identities SET verified_email = $1 WHERE id = $2', [a.work_email, existing]);
  const second = await accept(valid, a.organization_id, a.id);
  assert.ok(second);
  await t.test('activation / distinct second membership', () => assert.notEqual(second.membershipId, winner.membershipId));
  await t.test('activation / distinct firm identity', async () => assert.deepEqual((await db.query('SELECT identity_id, organization_id FROM firm_access.memberships WHERE id = $1',
    [second.membershipId])).rows, [{ identity_id: existing, organization_id: a.organization_id }]));
  await t.test('activation / two identities', async () => assert.equal((await rows('SELECT FROM firm_access.identities')).length, 2));
  return [winner, second] as const;
}
