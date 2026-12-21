import type { TestContext } from 'node:test';
import { acceptStaffHandoff } from '../fixtures/staff/handoff.ts';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import pg from 'pg';
import {
  correctStaffInvitation, issueStaffInvitation, reconcileStaffSend, resendStaffInvitation,
} from '../../../apps/api/src/staff-issue.ts';

import type { Session } from '../fixtures/access/request-reader.ts';

async function worker(job: object, expectedExit = 0) {
  const child = fork(new URL('../fixtures/staff/worker.ts', import.meta.url), [], {
    execArgv: [], env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced', timeout: 15000,
  });
  let result: unknown;
  child.once('message', message => { result = message; });
  const done = once(child, 'close');
  child.send(job);
  assert.deepEqual(await done, [expectedExit, null]);
  return result;
}

type RestartFixture = {
  db: pg.Pool;
  app: pg.Pool;
  sink: pg.Pool;
  home: Session;
  otherFirm: Session;
  issuer: string;
  observer: string;
  sender: string;
  spy: () => Promise<'failed'>;
};

async function checkPersistedAttempt(t: TestContext, fixture: RestartFixture, acknowledge: boolean) {
  const { db, app, sink, home, otherFirm, issuer, observer, sender, spy } = fixture;
  const firm = home.organizationId;
  const token = home.sessionToken;
  const request = randomUUID();
  const email = acknowledge ? 'accepted@firm.example' : 'uncertain@firm.example';
  const job = { firm, request, observer };
  await worker({ ...job, issuer, sender, token, email, acknowledge }, 77);
  const state = async () => (await db.query(`SELECT d.id, d.delivery, d.observed_at, d.sender_ack_at,
    i.id AS reference, i.expires_at, i.retired_at FROM firm_access.staff_actions d
    JOIN firm_access.staff_invitations i ON d.invitation_id = i.id
    WHERE d.organization_id = $1 AND d.request_id = $2 AND i.work_email = $3`, [firm, request, email])).rows;
  const original = await state();
  assert.equal(original.length, 1, 'staff-restart / one persisted offer ' + String(acknowledge));
  const [row] = original;
  await t.test('staff-restart / no observation yet ' + String(acknowledge), () => assert.equal(row.observed_at, null));
  await t.test('staff-restart / durable acknowledgement ' + String(acknowledge), () => assert.equal(Boolean(row.sender_ack_at), acknowledge));
  const status = { reference: row.reference, expiresAt: row.expires_at, delivery: 'unknown' };
  const retry = () => issueStaffInvitation(app, sink, spy, token, firm, request, email);
  const resend = () => resendStaffInvitation(app, sink, spy, token, firm, randomUUID(), row.reference);
  assert.deepEqual(await retry(), status);
  assert.equal(await resend(), null);
  assert.equal(await reconcileStaffSend(app, firm, request), null);
  assert.equal(await reconcileStaffSend(sink, otherFirm.organizationId, request), null);
  assert.equal(await acceptStaffHandoff(app, email, row.reference, row.id), 'unknown');
  const trusted = new pg.Pool({ connectionString: sender });
  try {
    await assert.rejects(trusted.query('SELECT FROM firm_access.staff_actions'), { code: '42501' });
    for (const [address, offer, action] of [['different@firm.example', row.reference, row.id],
      [email, randomUUID(), row.id], [email, row.reference, randomUUID()]] as const) {
      assert.equal(await acceptStaffHandoff(trusted, address, offer, action), 'unknown');
    }
    if (acknowledge) assert.equal(await acceptStaffHandoff(trusted, email, row.reference, row.id), 'unknown');
  } finally {
    await trusted.end();
  }
  assert.deepEqual(await state(), original);
  return { original, state, row, job, status, retry, resend };
}

async function checkStaffRestart(t: TestContext, db: pg.Pool, app: pg.Pool, sink: pg.Pool, home: Session, otherFirm: Session,
  issuer: string, observer: string, sender: string) {
  const firm = home.organizationId;
  const token = home.sessionToken;
  const counts = async () => (await db.query(`SELECT (SELECT count(*) FROM firm_access.memberships) AS members,
    (SELECT count(*) FROM firm_access.sessions) AS sessions, (SELECT count(*) FROM firm_access.identities) AS identities`)).rows;
  const before = await counts();
  const failures = await db.query(`SELECT f.operation, f.stage FROM protected_audit.staff_failures f
    JOIN firm_access.memberships m ON m.id = f.actor_id AND m.organization_id = f.organization_id
    JOIN firm_access.identities p ON m.identity_id = p.id AND p.verified_email = f.verified_email
    WHERE f.actor_id = $1 AND f.organization_id = $2 AND f.actor_role = 'administrator'
    ORDER BY f.stage, f.operation`, [home.membershipId, firm]);
  await t.test('staff-restart / failure evidence', () => assert.deepEqual(failures.rows, [
    { operation: 'correct', stage: 'command' }, { operation: 'issue', stage: 'command' },
    { operation: 'issue', stage: 'command' }, { operation: 'issue', stage: 'denial' },
    { operation: 'issue', stage: 'observation' }, { operation: 'issue', stage: 'observation' },
  ]));

  let sends = 0;
  const spy = async () => { sends++; return 'failed' as const; };
  const fixture = { db, app, sink, home, otherFirm, issuer, observer, sender, spy };
  for (const acknowledge of [false, true]) {
    const { original, state, row, job, status, retry, resend } =
      await checkPersistedAttempt(t, fixture, acknowledge);
    if (!acknowledge) {
      assert.deepEqual(await worker(job), status);
      assert.deepEqual(await retry(), status);
      assert.deepEqual(await state(), original);
      continue;
    }

    const replacement = await correctStaffInvitation(app, sink, spy, token, firm, randomUUID(),
      row.reference, 'replaced@firm.example');
    assert.ok(replacement && replacement.delivery === 'failed');
    const offers = async () => (await db.query(`SELECT id, work_email, issued_at, expires_at, retired_at
      FROM firm_access.staff_invitations ORDER BY id`)).rows;
    const snapshot = await offers();
    assert.ok(snapshot.find(o => o.id === row.reference).retired_at);
    const events = async () => (await db.query(`SELECT outcome FROM protected_audit.staff_issuance
      WHERE action_id = $1 AND invitation_id = $2 AND actor_id = $3 AND organization_id = $4
      AND outcome <> 'replayed' ORDER BY outcome`, [row.id, row.reference, home.membershipId, firm])).rows.map(r => r.outcome);
    await db.query(`ALTER TABLE protected_audit.staff_issuance ADD CONSTRAINT unavailable
      CHECK (outcome <> 'confirmed_sent') NOT VALID`);
    assert.deepEqual(await worker(job), status);
    assert.deepEqual(await events(), ['created', 'unknown']);
    assert.equal((await db.query(`SELECT FROM protected_audit.staff_failures
      WHERE action_id = $1 AND stage = 'observation'`, [row.id])).rowCount, 1);
    await db.query('ALTER TABLE protected_audit.staff_issuance DROP CONSTRAINT unavailable');
    const sent = { ...status, delivery: 'sent' };
    assert.deepEqual(await Promise.all([worker(job), worker(job)]), [sent, sent]);
    assert.deepEqual(await retry(), sent);
    assert.deepEqual(await events(), ['confirmed_sent', 'created', 'unknown']);
    assert.equal(await resend(), null);
    assert.equal(await correctStaffInvitation(app, sink, spy, token, firm, randomUUID(),
      row.reference, 'retired@firm.example'), null);
    assert.deepEqual(await offers(), snapshot);
    assert.deepEqual((await db.query('SELECT delivery FROM firm_access.staff_actions WHERE invitation_id = $1',
      [replacement.reference])).rows, [{ delivery: 'failed' }]);
  }
  await t.test('staff-restart / one send', () => assert.equal(sends, 1)); // Only the explicit correction.
  assert.deepEqual(await counts(), before);
}

export { checkStaffRestart };
