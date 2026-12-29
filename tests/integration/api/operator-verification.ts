import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { Pool } from 'pg';
import type { issuerAccess } from '../../../apps/operator/identity/database/issuer.repository.ts';
import type { OperatorAccess } from '../../../apps/operator/server/database/operator.repository.ts';
import {
  approvalRequest, assignSyntheticFirm, retireAssignment, submitAssignment,
} from '../fixtures/operator/assignments.ts';

type Sessions = ReturnType<typeof issuerAccess>;
type Binding = Parameters<Sessions['issue']>[0];
type Fixture = { admin: Pool; sessions: Sessions; panel: OperatorAccess };
type Request = ReturnType<typeof approvalRequest>;

const email = 'first@example.test';
const firm = 'River CPA';

async function verifyIntake(t: TestContext, admin: Pool, actor: string) {
  const item = approvalRequest(actor, email, firm);
  for (const [label, change] of [
    ['unregistered operator', { actor: randomUUID() }],
    ['different recipient domain', { email: 'first@example.org' }],
    ['elapsed deadline', { expires: new Date(0) }],
    ['replacement without an original offer', { replaces: randomUUID() }],
  ] as const) {
    await t.test(label, async () => assert.equal(await submitAssignment(admin, { ...item, ...change }), false));
  }
  if (!await submitAssignment(admin, item)) throw new Error('Expected a first intake');
  await t.test('a repeated list cannot extend approval', async () =>
    assert.equal(await submitAssignment(admin, { ...item, expires: new Date(Date.now() + 900_000) }), false));
  await t.test('a second open list entry for this partner is rejected', async () =>
    assert.equal(await submitAssignment(admin, { ...approvalRequest(actor, email, firm), partner: item.partner }), false));
  await t.test('assignment evidence identifies the custodian and assigned actor', async () => {
    const events = await admin.query(`SELECT FROM protected_audit.verification_events
      WHERE actor_id = $1 AND request_id = $2 AND login_oid = 'principle_staging_migrator'::regrole
        AND action = 'assign' AND succeeded`, [actor, item.request]);
    assert.equal(events.rowCount, 1);
  });
}

async function rollbackOnMissingAudit(t: TestContext, admin: Pool, item: Request, confirm: () => Promise<boolean>) {
  await admin.query(`ALTER TABLE protected_audit.verification_events
    ADD CONSTRAINT reject_proof CHECK (action <> 'confirm' OR NOT succeeded) NOT VALID`);
  try {
    await t.test('a receipt failure is observable by the panel', async () =>
      assert.rejects(confirm(), { code: '23514' }));
  } finally {
    await admin.query('ALTER TABLE protected_audit.verification_events DROP CONSTRAINT reject_proof');
  }
  await t.test('no proof survives the failed transaction', async () => {
    const checks = await admin.query('SELECT FROM firm_access.initial_checks WHERE approval_id = $1', [item.approval]);
    assert.equal(checks.rowCount, 0);
  });
}

async function waitForConfirmation(admin: Pool, blocker: number) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const waiting = await admin.query(`SELECT FROM pg_stat_activity
      WHERE usename = 'principle_staging_operator_primary' AND wait_event_type = 'Lock'
        AND $1 = ANY(pg_blocking_pids(pid))`, [blocker]);
    if (waiting.rowCount === 1) return;
    await delay(10);
  }
  throw new Error('Confirmation never waited for the approval lock');
}

async function disableWhileWaiting(t: TestContext, { admin, panel }: Fixture, actor: string, digest: Buffer) {
  const item = await assignSyntheticFirm(admin, actor, email, firm);
  const lock = await admin.connect();
  try {
    await lock.query('BEGIN');
    const locked = await lock.query(`SELECT pg_backend_pid() AS blocker FROM firm_access.approvals
      WHERE id = $1 FOR UPDATE`, [item.approval]);
    if (locked.rowCount !== 1) throw new Error('Expected one locked approval');
    const pending = panel.confirmRecipient(digest, item.approval, item.request, email);
    try {
      await waitForConfirmation(admin, locked.rows[0].blocker);
      // Commit the login change on a separate connection before releasing the approval.
      await admin.query('ALTER ROLE principle_staging_operator_primary NOLOGIN');
    } finally {
      await lock.query('ROLLBACK');
      await pending;
    }
    await t.test('the waiting confirmation is denied', async () => assert.equal(await pending, false));
    await t.test('the disabled operator leaves no proof', async () => {
      const checks = await admin.query('SELECT FROM firm_access.initial_checks WHERE approval_id = $1', [item.approval]);
      assert.equal(checks.rowCount, 0);
    });
  } finally {
    lock.release(true);
    await admin.query('ALTER ROLE principle_staging_operator_primary LOGIN');
  }
}

async function concurrentConfirmation(t: TestContext, admin: Pool, item: Request, confirm: () => Promise<boolean>) {
  const results = await Promise.all([confirm(), confirm()]);
  await t.test('exactly one concurrent confirmation succeeds', () =>
    assert.equal(results.filter(Boolean).length, 1));
  await t.test('a later duplicate cannot refresh verification', async () => assert.equal(await confirm(), false));
  await t.test('the only proof has one protected receipt with matching actor, request and evidence', async () => {
    const events = await admin.query(`SELECT FROM firm_access.initial_checks c
      JOIN protected_audit.verification_events e USING (approval_id, evidence_id, actor_id)
      WHERE c.approval_id = $1 AND e.request_id = $2 AND e.actor_id = $3
        AND e.action = 'confirm' AND e.succeeded AND e.login_oid = 'principle_staging_operator_primary'::regrole`,
    [item.approval, item.request, item.actor]);
    assert.equal(events.rowCount, 1);
  });
  await t.test('the earlier MFA deadline caps the proof', async () => {
    const result = await admin.query(`SELECT c.valid_until = s.expires_at AS capped
      FROM firm_access.initial_checks c JOIN firm_access.operator_sessions s USING (actor_id)
      WHERE c.approval_id = $1`, [item.approval]);
    assert.equal(result.rows[0]?.capped, true);
  });
}

async function replaceInvitation(t: TestContext, { panel, admin }: Fixture, item: Request, digest: Buffer) {
  const issue = async (approval: string) => {
    const current = (await panel.queue(digest)).find(row => row.approval === approval);
    if (!current?.evidence) throw new Error('Expected verified assignment');
    const result = await panel.issue(approval, {
      evidence: current.evidence, email, digest, reason: 'initial_administrator_onboarding',
    });
    if (!result?.dispatch) throw new Error('Expected one new invitation');
    return result.dispatch;
  };
  const original = await issue(item.approval);
  const next = { ...approvalRequest(item.actor, email, firm), partner: item.partner, replaces: original.invitation };
  await t.test('a mismatched replacement fails atomically', async () =>
    assert.equal(await submitAssignment(admin, { ...next, replaces: randomUUID() }, item.approval), false));
  await t.test('failed replacement leaves the old approval current', async () =>
    assert.ok((await panel.queue(digest)).some(row => row.approval === item.approval)));
  if (!await submitAssignment(admin, next, item.approval)) throw new Error('Expected an authorized replacement');
  const pending = (await panel.queue(digest)).find(row => row.approval === next.approval);
  await t.test('the replacement requires separate contact verification', () =>
    assert.equal(pending?.request, next.request));
  await t.test('pending verification identifies the existing firm', () =>
    assert.equal(pending?.firm, original.firm));
  if (!await panel.confirmRecipient(digest, next.approval, next.request, email)) throw new Error('Expected new proof');
  const replacement = await issue(next.approval);
  await t.test('replacement retains the original firm', () => assert.equal(replacement.firm, original.firm));
  await t.test('the prior unconsumed invitation was canceled', async () => {
    const rows = await admin.query('SELECT FROM firm_access.invitations WHERE id = $1 AND cancelled_at IS NOT NULL',
      [original.invitation]);
    assert.equal(rows.rowCount, 1);
  });
}

async function checkScope(t: TestContext, { admin, panel }: Fixture, actor: string, digest: Buffer) {
  const expired = await assignSyntheticFirm(admin, actor, email, firm);
  const other = await assignSyntheticFirm(admin, actor, email, firm);
  const before = await panel.queue(digest);
  assert.ok([expired, other].every(item => before.some(row => row.approval === item.approval)),
    'Expected both assignments to be visible before the change');
  const changes = await admin.query(`UPDATE firm_access.verification_requests
    SET expires_at = CASE WHEN approval_id = $1 THEN now() - interval '1 second' ELSE expires_at END,
        actor_id = CASE WHEN approval_id = $2 THEN gen_random_uuid() ELSE actor_id END
    WHERE approval_id IN ($1, $2)`, [expired.approval, other.approval]);
  assert.equal(changes.rowCount, 2, 'Expected both assignments to change after the first read');
  const current = await panel.queue(digest);
  for (const [reason, item] of [['expired', expired], ['other operator', other]] as const) {
    await t.test(reason + ' assignment is hidden', () =>
      assert.equal(current.some(row => row.approval === item.approval), false));
    await t.test(reason + ' assignment cannot be confirmed', async () =>
      assert.equal(await panel.confirmRecipient(digest, item.approval, item.request, email), false));
  }
}

async function checkVerifications(t: TestContext, fixture: Fixture, binding: Binding) {
  const { admin, panel, sessions } = fixture;
  const { actor } = binding;
  const digest = randomBytes(32);
  const now = Math.floor(Date.now() / 1000);
  if (!await sessions.issue(binding, digest, now, now + 300)) throw new Error('Expected fresh operator MFA');
  await t.test('fresh verification scope', child => checkScope(child, fixture, actor, digest));
  await t.test('protected approval intake', child => verifyIntake(child, admin, actor));
  await t.test('login disabled during approval lock wait', child => disableWhileWaiting(child, fixture, actor, digest));
  const item = await assignSyntheticFirm(admin, actor, email, firm);
  const confirm = () => panel.confirmRecipient(digest, item.approval, item.request, email);
  await t.test('a different request cannot verify this approval', async () =>
    assert.equal(await panel.confirmRecipient(digest, item.approval, randomUUID(), email), false));
  await t.test('a case difference in the approved address is rejected', async () =>
    assert.equal(await panel.confirmRecipient(digest, item.approval, item.request, 'First@example.test'), false));
  await t.test('audit rollback', child => rollbackOnMissingAudit(child, admin, item, confirm));
  await t.test('duplicate confirmation', child => concurrentConfirmation(child, admin, item, confirm));
  await t.test('replacement', child => replaceInvitation(child, fixture, item, digest));

  const retired = await assignSyntheticFirm(admin, actor, email, firm);
  if (!await retireAssignment(admin, retired.approval)) throw new Error('Expected the custodian to retire the approval');
  await t.test('retirement invalidates the pending selection', async () =>
    assert.equal(await panel.confirmRecipient(digest, retired.approval, retired.request, email), false));
  const pending = await assignSyntheticFirm(admin, actor, email, firm);
  const expiry = await admin.query(`UPDATE firm_access.operator_sessions SET mfa_at = now() - interval '5 minutes',
    expires_at = now() - interval '1 second' WHERE digest = $1`, [digest]);
  assert.equal(expiry.rowCount, 1, 'Expected exactly one elapsed session');
  await t.test('expired MFA cannot confirm a pending assignment', async () =>
    assert.equal(await panel.confirmRecipient(digest, pending.approval, pending.request, email), false));
}

export { checkVerifications };
