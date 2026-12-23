import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type pg from 'pg';
import { beginRestoration, seal } from '../fixtures/access/restoration.ts';
import { activateFirstAdmin, verifyFirstAdmin, type AccountReader } from '../../../apps/api/src/identity.ts';

type ActivationInputs = {
  db: pg.Pool;
  operator: pg.Pool;
  service: pg.Pool;
  readAccount: AccountReader;
  issuedAt: number;
  first: { id: string; organization_id: string; work_email: string };
  target: { invitation_id: string; organization_id: string };
  firstProof: string;
  targetProof: string;
  freshProof: () => Promise<string>;
  forwarded: string;
  passwordOnly: string;
};

function activationAttempts({ db, service, target, targetProof, readAccount }: ActivationInputs) {
  const firm = target.organization_id;
  const invite = target.invitation_id;
  const accept = (token = targetProof, org = firm, id = invite) => activateFirstAdmin(service, org, id, token, readAccount);
  async function denied(reason: string, ...args: Parameters<typeof accept>) {
    assert.ok((await accept(...args)) === null, 'activation / denied / ' + reason);
  }
  const rows = async (sql: string) => (await db.query(sql)).rows;
  const expectNoActivation = async () => {
    for (const table of ['identities', 'memberships', 'sessions']) {
      assert.equal((await rows('SELECT FROM firm_access.' + table)).length, 0, 'activation / no rows in ' + table);
    }
    assert.equal((await rows('SELECT FROM firm_access.invitations WHERE consumed_at IS NOT NULL')).length, 0);
    assert.equal((await rows("SELECT FROM protected_audit.events WHERE outcome = 'activated'")).length, 0);
  };
  return { firm, invite, accept, denied, rows, expectNoActivation };
}

type Attempts = ReturnType<typeof activationAttempts>;

async function checkWriterGrants({ db, service }: ActivationInputs, { denied, expectNoActivation }: Attempts) {
  await denied('missing execute grant');
  const command = 'firm_access.activate(uuid,uuid,uuid,text,text,text,text,bigint,bigint,bytea)';
  assert.equal((await service.query("SELECT has_function_privilege($1, 'EXECUTE') AS allowed",
    [command])).rows[0].allowed, false);
  await db.query('GRANT EXECUTE ON FUNCTION ' + command + ' TO identity_reader');
  const writer = 'protected_audit.record_activation(uuid)';
  await db.query('REVOKE EXECUTE ON FUNCTION ' + writer + ' FROM principle_access_owner');
  try {
    await denied('missing protected writer');
    await expectNoActivation();
  } finally {
    await db.query('GRANT EXECUTE ON FUNCTION ' + writer + ' TO principle_access_owner');
  }
  await assert.rejects(service.query('SELECT * FROM firm_access.sessions'), { code: '42501' });
  await assert.rejects(service.query('DELETE FROM protected_audit.events'), { code: '42501' });
}

async function checkStanding(input: ActivationInputs, attempts: Attempts) {
  const { issuedAt, readAccount, service, first, targetProof, firstProof, passwordOnly, forwarded } = input;
  const { rows, firm, invite, denied, expectNoActivation } = attempts;
  // An earlier successful observation must never authorize a later activation.
  const invitations = await rows('SELECT * FROM firm_access.invitations ORDER BY id');
  for (const change of [{ disabled: true }, { validAfterSeconds: issuedAt }]) {
    let changed = false;
    const current: AccountReader = async (key, signal) => {
      const record = await readAccount(key, signal);
      return changed && record ? { ...record, ...change } : record;
    };
    assert.ok(await verifyFirstAdmin(service, firm, invite, targetProof, current));
    changed = true;
    assert.ok(await activateFirstAdmin(service, firm, invite, targetProof, current) === null);
    await expectNoActivation();
    assert.deepEqual(await rows('SELECT * FROM firm_access.invitations ORDER BY id'), invitations);
  }
  assert.ok(await activateFirstAdmin(service, firm, invite, targetProof, async () => null) === null);
  await expectNoActivation();
  // A forwarded invitation with valid MFA in the correct tenant still requires the exact recipient.
  await denied('forwarded invitation', forwarded, first.organization_id, first.id);
  await denied('unknown invitation', firstProof, first.organization_id, randomUUID());
  await denied('wrong proof for target', firstProof);
  await denied('incomplete MFA', passwordOnly, first.organization_id, first.id);
  await denied('other firm', targetProof, first.organization_id);
  await denied('unreadable proof', 'invalid');
  await expectNoActivation();
}

async function contend(db: pg.Pool, { accept, rows, firm }: Attempts,
  mutation: string, count = 1, params = [firm]) {
  // The verifier sees committed state while the writer holds a conflicting lock.
  // Commit the change only once all contenders have reached the activation SQL.
  const client = await db.connect();
  let settled: Promise<unknown> | undefined;
  try {
    await client.query('BEGIN');
    await client.query(mutation, params);
    const contenders = Array.from({ length: count }, () => accept());
    // Observe early rejections while checking locks. The normal path still rejects.
    settled = Promise.allSettled(contenders);
    for (let i = 0; ; i++) {
      const waiting = await rows(`SELECT FROM pg_stat_activity WHERE usename = 'identity_reader'
        AND wait_event_type = 'Lock' AND starts_with(ltrim(query), 'SELECT firm_access.activate(')`);
      if (waiting.length === count) break;
      assert.ok(i < 250, 'activation must wait for the current rows');
      await delay(20);
    }
    await client.query('COMMIT');
    return await Promise.all(contenders);
  } finally {
    // On a failed prerequisite, unblock the writers before waiting for them.
    // The caller can only restore the fixture once every attempt has finished.
    client.release(true);
    await settled;
  }
}

async function checkLockedChanges({ db, first }: ActivationInputs, attempts: Attempts) {
  const { firm, denied, expectNoActivation } = attempts;
  const changeEmail = 'UPDATE firm_access.invitations SET work_email = $2 WHERE organization_id = $1';
  try {
    const changed = await contend(db, attempts, changeEmail, 1, [firm, 'changed@work.example']);
    assert.ok(changed.every(value => value === null), 'activation / changed address while blocked');
    await expectNoActivation();
  } finally {
    await db.query(changeEmail, [firm, first.work_email]);
  }
  for (const [reason, mutation, reset] of [
    ['changed tenant', "UPDATE firm_access.identity_tenants SET tenant = 'changed' WHERE organization_id = $1",
      "UPDATE firm_access.identity_tenants SET tenant = 'tenant-b' WHERE organization_id = $1"],
    ['cancelled invitation', 'UPDATE firm_access.invitations SET cancelled_at = now() WHERE organization_id = $1',
      'UPDATE firm_access.invitations SET cancelled_at = NULL WHERE organization_id = $1'],
    ['expired invitation', "UPDATE firm_access.invitations SET issued_at = now() - interval '1 hour', expires_at = now() WHERE organization_id = $1",
      "UPDATE firm_access.invitations SET issued_at = now(), expires_at = now() + interval '5 minutes' WHERE organization_id = $1"],
  ]) {
    try {
      const changed = await contend(db, attempts, mutation);
      assert.ok(changed.every(value => value === null), 'activation / blocked by ' + reason);
      await denied(reason);
      await expectNoActivation();
    } finally {
      await db.query(reset, [firm]);
    }
  }
}

async function restoreAfterHold(t: TestContext, input: ActivationInputs, attempts: Attempts) {
  const { db, freshProof } = input;
  const { firm, denied, expectNoActivation } = attempts;
  const changed = await contend(db, attempts, 'UPDATE firm_access.organizations SET active=false WHERE id=$1');
  await t.test('activation / firm frozen during activation', () => assert.deepEqual(changed, [null]));
  await denied('inactive firm');
  await expectNoActivation();
  const restoration = await beginRestoration(db, firm);
  assert.equal(await seal(db, firm, restoration), true, 'activation / restoration cutoff required');
  await denied('stale MFA after restoration');
  // Authentication proofs record whole seconds. The next proof must be
  // unambiguously newer than the committed recovery cutoff.
  await delay(1100);
  return { ...input, targetProof: await freshProof() };
}

// Retirement is irreversible. Verify the denial both during activation
// and on the next proof read, then use a newly approved replacement.
async function retireDuringActivation(t: TestContext, input: ActivationInputs, attempts: Attempts) {
  const { db, operator, service, targetProof, readAccount } = input;
  const { firm, invite, expectNoActivation } = attempts;
  const results = await contend(db, attempts, `UPDATE firm_access.approvals SET retired=true
    WHERE id=(SELECT approval_id FROM firm_access.invitations WHERE id=$1)`, 1, [invite]);
  await t.test('activation / approval retired during activation', () => assert.deepEqual(results, [null]));
  await t.test('activation / no proof for retired approval', async () =>
    assert.equal(await verifyFirstAdmin(service, firm, invite, targetProof, readAccount), null));
  await expectNoActivation();
  const approval = randomUUID();
  await db.query(`INSERT INTO firm_access.approvals (id, partner_id, administrator_name, work_email, replaces)
    SELECT $1, partner_id, administrator_name, work_email, $2 FROM firm_access.approvals
    WHERE id=(SELECT approval_id FROM firm_access.invitations WHERE id=$2)`, [approval, invite]);
  const { rows: [target] } = await operator.query('SELECT * FROM firm_access.provision($1)', [approval]);
  assert.equal(target?.outcome, 'replaced', 'activation / replacement approval required');
  return activationAttempts({ ...input, target });
}

async function checkAtomicRollback({ db }: ActivationInputs, { denied, expectNoActivation }: Attempts) {
  for (const table of ['firm_access.sessions', 'protected_audit.events']) {
    await db.query('ALTER TABLE ' + table + ' ADD CONSTRAINT unavailable CHECK (false) NOT VALID');
    try {
      await denied('unavailable ' + table);
      await expectNoActivation();
    } finally {
      await db.query('ALTER TABLE ' + table + ' DROP CONSTRAINT unavailable');
    }
  }
}

async function checkRace(t: TestContext, { db, first }: ActivationInputs, attempts: Attempts) {
  const { firm, invite, rows, denied } = attempts;
  const results = await contend(db, attempts, 'SELECT FROM firm_access.organizations WHERE id = $1 FOR UPDATE', 6);
  const winner = results.find(Boolean);
  assert.ok(winner, 'activation / winning session required');
  await t.test('activation / one winner', () => assert.equal(results.filter(Boolean).length, 1));
  await denied('replay');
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
  assert.equal(events.length, 1, 'activation / one receipt');
  const [event] = events;
  await t.test('activation / protected receipt schema', () => assert.deepEqual(event, {
    receipt_id: event.receipt_id, occurred_at: event.occurred_at, organization_id: firm,
    invitation_id: invite, cancelled_invitation_id: null, actor_id: winner.membershipId,
    verified_email: first.work_email, actor_role: 'administrator', source: 'firm_access.activate',
    action: 'invitation.accept_activate_and_start_session', reason: 'initial_administrator_onboarding',
    outcome: 'activated',
  }));
  return winner;
}

async function checkReissue({ db, operator }: ActivationInputs, { invite }: Attempts) {
  const [{ approval_id }] = (await db.query('SELECT approval_id FROM firm_access.invitations WHERE id = $1', [invite])).rows;
  const issue = async (id: string) => (await operator.query('SELECT * FROM firm_access.provision($1)', [id])).rows[0];
  assert.equal((await issue(approval_id)).outcome, 'denied');
  await db.query('UPDATE firm_access.approvals SET retired = true WHERE id = $1', [approval_id]);
  const next = randomUUID();
  await db.query(`INSERT INTO firm_access.approvals (id, partner_id, administrator_name, work_email, replaces)
    SELECT $1, partner_id, administrator_name, work_email, $2 FROM firm_access.approvals WHERE id = $3`,
    [next, invite, approval_id]);
  assert.equal((await issue(next)).outcome, 'denied');
}

async function activateFirstTenant(t: TestContext, { db, first, firstProof }: ActivationInputs,
  { denied, accept, rows }: Attempts, winner: Awaited<ReturnType<typeof checkRace>>) {
  // A second tenant has the same address and subject. Reuse only its own exact identity.
  const existing = randomUUID();
  await db.query(`INSERT INTO firm_access.identities (id, organization_id, issuer, tenant, subject, verified_email)
    VALUES ($1, $2, 'https://securetoken.google.com/example-project', 'tenant-a', 'same-subject', 'unmatched@work.example')`,
    [existing, first.organization_id]);
  await denied('identity email mismatch', firstProof, first.organization_id, first.id);
  await db.query('UPDATE firm_access.identities SET verified_email = $1 WHERE id = $2', [first.work_email, existing]);
  const second = await accept(firstProof, first.organization_id, first.id);
  assert.ok(second, 'activation / second tenant session required');
  await t.test('activation / distinct second membership', () => assert.notEqual(second.membershipId, winner.membershipId));
  await t.test('activation / distinct firm identity', async () => assert.deepEqual((await db.query('SELECT identity_id, organization_id FROM firm_access.memberships WHERE id = $1',
    [second.membershipId])).rows, [{ identity_id: existing, organization_id: first.organization_id }]));
  await t.test('activation / two identities', async () => assert.equal((await rows('SELECT FROM firm_access.identities')).length, 2));
  return second;
}

async function checkActivation(t: TestContext, input: ActivationInputs) {
  const original = activationAttempts(input);
  await checkWriterGrants(input, original);
  await checkStanding(input, original);
  await checkLockedChanges(input, original);
  const restored = await restoreAfterHold(t, input, original);
  const attempts = await retireDuringActivation(t, restored, activationAttempts(restored));
  await checkAtomicRollback(input, attempts);
  const winner = await checkRace(t, input, attempts);
  await checkReissue(input, attempts);
  const second = await activateFirstTenant(t, input, attempts, winner);
  return [winner, second] as const;
}

export { checkActivation };
