import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { checkVerifications } from './operator-verification.ts';
import { issuerAccess, verifyIssuer } from '../../../apps/operator/identity/database/issuer.repository.ts';
import { deliveryAccess, loadPrivilegeChecks, operatorAccess } from '../../../apps/operator/server/database/operator.repository.ts';

const primary = 'principle_staging_operator_primary';
const backup = 'principle_staging_operator_backup';
const issuer = 'principle_staging_operator_issuer';
const observer = 'principle_staging_operator_observer';
const digest = () => randomBytes(32);

async function login(t: TestContext, admin: pg.Pool, user: typeof primary | typeof backup | typeof issuer | typeof observer | 'principle_staging_accounts') {
  const { host, port, database } = admin.options;
  const password = randomBytes(32).toString('hex');
  const pool = new pg.Pool({ host, port, database, user, password });
  t.after(async () => {
    await pool.end();
    await admin.query(`ALTER ROLE ${user} NOLOGIN PASSWORD NULL`);
  });
  // The role names are constants. ALTER ROLE takes a literal, here generated hex only.
  await admin.query(`ALTER ROLE ${user} LOGIN PASSWORD '${password}'`);
  return pool;
}

async function registerOperator(t: TestContext, admin: pg.Pool, email = 'operator@example.test',
  user: typeof primary | typeof backup = primary) {
  const actor = randomUUID();
  t.after(async () => {
    await admin.query('DELETE FROM firm_access.operators WHERE actor_id = $1', [actor]);
    await admin.query('DELETE FROM protected_audit.operator_session_events WHERE actor_id = $1', [actor]);
  });
  await admin.query(`INSERT INTO firm_access.operators(login_oid, login_name, actor_id, operator_name, verified_email)
    VALUES ($1::regrole, $1, $2, 'Example Operator', $3)`, [user, actor, email]);
  const identity = user === primary
    ? { uid: 'synthetic', subject: 'accounts.google.com:1234567890' }
    : { uid: 'second', subject: 'accounts.google.com:1234567891' };
  return { actor, user, email, ...identity };
}

type Fixture = {
  admin: pg.Pool;
  sessions: ReturnType<typeof issuerAccess>;
  panel: ReturnType<typeof operatorAccess>;
  second: ReturnType<typeof operatorAccess>;
  deliveries: ReturnType<typeof deliveryAccess>;
};

async function deniedSessions(t: TestContext, { admin, sessions }: Fixture) {
  const binding = await registerOperator(t, admin);
  const now = Math.floor(Date.now() / 1000);
  const issue = () => sessions.issue(binding, digest(), now, now + 300);
  for (const [label, changes] of [
    ['different actor', { actor: randomUUID() }],
    ['different named login', { user: 'principle_staging_operator_backup' }],
    ['email case mismatch', { email: 'Operator@example.test' }],
  ] as const) {
    await t.test(label, async () =>
      assert.equal(await sessions.issue({ ...binding, ...changes }, digest(), now, now + 300), false));
  }
  for (const [label, authTime, expiresAt] of [
    ['future authentication', now + 120, now + 300],
    ['expired proof', now - 300, now],
    ['over five minutes from MFA', now - 60, now + 241],
  ] as const) {
    await t.test(label, async () =>
      assert.equal(await sessions.issue(binding, digest(), authTime, expiresAt), false));
  }
  await t.test('invalid digest length', async () =>
    assert.equal(await sessions.issue(binding, randomBytes(31), now, now + 300), false));

  for (const [label, alter, restore] of [
    ['disabled operator', 'NOLOGIN', 'LOGIN'],
    ['elevated operator', 'CREATEDB', 'NOCREATEDB'],
  ]) {
    await t.test(label, async () => {
      try {
        await admin.query(`ALTER ROLE ${primary} ${alter}`);
        assert.equal(await issue(), false);
      } finally {
        await admin.query(`ALTER ROLE ${primary} ${restore}`);
      }
    });
  }
  await t.test('stale registered login OID', async () => {
    await admin.query("UPDATE firm_access.operators SET login_oid = 'postgres'::regrole WHERE actor_id = $1",
      [binding.actor]);
    assert.equal(await issue(), false);
  });
  await t.test('no rejected request created a session', async () => {
    const result = await admin.query('SELECT FROM firm_access.operator_sessions WHERE actor_id = $1', [binding.actor]);
    assert.equal(result.rowCount, 0);
  });
}

// Disable the actor after the request is already waiting. A preflight-only
// permission check would miss the committed change.
async function disableWhileWaiting(t: TestContext, { admin, sessions }: Fixture) {
  const binding = await registerOperator(t, admin);
  const now = Math.floor(Date.now() / 1000);
  const lock = await admin.connect();
  try {
    await lock.query('BEGIN');
    await lock.query('SELECT FROM firm_access.operators WHERE actor_id = $1 FOR UPDATE', [binding.actor]);
    const pending = sessions.issue(binding, digest(), now, now + 300);
    try {
      const deadline = Date.now() + 5000;
      while (true) {
        const waiting = await admin.query(`SELECT FROM pg_stat_activity
          WHERE usename = $1 AND wait_event_type = 'Lock'`, [issuer]);
        if (waiting.rowCount === 1) break;
        if (Date.now() >= deadline) throw new Error('Issuer never waited for the actor lock');
        await delay(10);
      }
      await lock.query(`ALTER ROLE ${primary} NOLOGIN`);
      await lock.query('COMMIT');
      assert.equal(await pending, false);
    } finally {
      await lock.query('ROLLBACK');
      await pending;
    }
  } finally {
    lock.release(true);
    await admin.query(`ALTER ROLE ${primary} LOGIN`);
  }
}

async function rotation(t: TestContext, { admin, sessions, panel }: Fixture) {
  const binding = await registerOperator(t, admin);
  const now = Math.floor(Date.now() / 1000);
  const first = digest();
  const latest = digest();
  if (!await sessions.issue(binding, first, now - 60, now + 240)) throw new Error('Initial session missing');
  await t.test('registered login can read its empty queue', async () => assert.deepEqual(await panel.queue(first), []));
  if (!await sessions.issue(binding, latest, now, now + 300)) throw new Error('Fresh sign-in failed');
  await t.test('rotation retires the previous cookie', async () => assert.rejects(panel.queue(first), /unavailable/));
  await t.test('delayed older MFA cannot replace a newer session', async () =>
    assert.equal(await sessions.issue(binding, digest(), now - 1, now + 299), false));
  await t.test('old cookie cannot sign out the new session', async () =>
    assert.equal(await sessions.revoke(binding, first), false));
  await t.test('new cookie remains usable', async () => assert.deepEqual(await panel.queue(latest), []));
  if (!await sessions.revoke(binding, latest)) throw new Error('Sign-out failed');
  await t.test('sign-out takes immediate effect at the panel', async () =>
    assert.rejects(panel.queue(latest), /unavailable/));
  await t.test('completed sign-out prevents replay of the same MFA', async () =>
    assert.equal(await sessions.issue(binding, digest(), now, now + 300), false));
  await t.test('protected sign-out receipt identifies the actor', async () => {
    const result = await admin.query(`SELECT FROM protected_audit.operator_session_events
      WHERE actor_id = $1 AND action = 'revoke' AND succeeded`, [binding.actor]);
    assert.equal(result.rowCount, 1);
  });
}

async function afterSignOut(t: TestContext, { admin, sessions }: Fixture) {
  const binding = await registerOperator(t, admin);
  const now = Math.floor(Date.now() / 1000);
  const prior = digest();
  if (!await sessions.issue(binding, prior, now - 60, now + 240)) throw new Error('Initial session missing');
  if (!await sessions.revoke(binding, prior)) throw new Error('Initial sign-out failed');
  // Set a deterministic past sign-out in the disposable fixture, so both
  // the delayed proof and a later, genuinely fresh proof are in the past.
  const previous = await admin.query(`UPDATE firm_access.operator_sessions SET revoked_at = to_timestamp($1)
    WHERE digest = $2 AND revoked_at IS NOT NULL`, [now - 10, prior]);
  if (previous.rowCount !== 1) throw new Error('Expected one revoked session');
  for (const [label, authenticated] of [
    ['unused proof predating sign-out', now - 20],
    ['same-second proof', now - 10],
  ] as const) {
    await t.test(label + ' cannot restore access', async () =>
      assert.equal(await sessions.issue(binding, digest(), authenticated, authenticated + 300), false));
  }
  await t.test('a fresh sign-in after revocation is accepted', async () =>
    assert.equal(await sessions.issue(binding, digest(), now - 1, now + 299), true));
}

async function concurrentProof(t: TestContext, { admin, sessions }: Fixture) {
  const binding = await registerOperator(t, admin);
  const now = Math.floor(Date.now() / 1000);
  const issue = () => sessions.issue(binding, digest(), now, now + 300);
  const results = await Promise.all([issue(), issue()]);
  await t.test('one response confirms the proof', () => assert.equal(results.filter(Boolean).length, 1));
  await t.test('only one session is inserted', async () => {
    const issued = await admin.query('SELECT FROM firm_access.operator_sessions WHERE actor_id = $1', [binding.actor]);
    assert.equal(issued.rowCount, 1);
  });
  await t.test('the losing request records a denial', async () => {
    const denied = await admin.query(`SELECT FROM protected_audit.operator_session_events
      WHERE actor_id = $1 AND action = 'issue' AND NOT succeeded`, [binding.actor]);
    assert.equal(denied.rowCount, 1);
  });
}

async function receiptFailure(t: TestContext, { admin, sessions, panel }: Fixture) {
  const binding = await registerOperator(t, admin);
  const now = Math.floor(Date.now() / 1000);
  const first = digest();
  if (!await sessions.issue(binding, first, now - 1, now + 299)) throw new Error('Initial session missing');
  try {
    await admin.query('ALTER TABLE protected_audit.operator_session_events ADD CONSTRAINT reject_receipt CHECK (false) NOT VALID');
    await t.test('missing receipt prevents confirmation', async () =>
      assert.rejects(sessions.issue(binding, digest(), now, now + 300), { code: '23514' }));
    await t.test('failed rotation preserves the previous session', async () =>
      assert.deepEqual(await panel.queue(first), []));
    await t.test('failed rotation inserts no extra session', async () => {
      const result = await admin.query('SELECT FROM firm_access.operator_sessions WHERE actor_id = $1', [binding.actor]);
      assert.equal(result.rowCount, 1);
    });
  } finally {
    await admin.query('ALTER TABLE protected_audit.operator_session_events DROP CONSTRAINT IF EXISTS reject_receipt');
  }
}

type BrowserCheck = (t: TestContext, fixture: Fixture) => Promise<void>;

async function checkOperatorIssuer(t: TestContext, admin: pg.Pool, checkBrowser: BrowserCheck) {
  const { host, user, database, connectionString } = admin.options;
  if (host !== '127.0.0.1' || connectionString || user !== 'postgres' || database !== 'principle_staging') {
    throw new Error('Expected isolated operator PostgreSQL fixture');
  }
  const disabled = await admin.query(`SELECT FROM pg_authid WHERE rolname IN ($1,$2,$3,$4)
    AND NOT rolcanlogin AND rolpassword IS NULL`, [primary, issuer, observer, backup]);
  if (disabled.rowCount !== 4) throw new Error('All fixture logins must be disabled without credentials');
  await t.test('separate issuer and named panel logins', child => verifySessions(child, admin, checkBrowser));
}

async function verifySessions(t: TestContext, admin: pg.Pool, checkBrowser: BrowserCheck) {
  const [issuerPool, operatorPool, observerPool, secondPool, checks] = await Promise.all([
    login(t, admin, issuer), login(t, admin, primary), login(t, admin, observer),
    login(t, admin, backup), loadPrivilegeChecks(),
  ]);
  await Promise.all([verifyIssuer(issuerPool), checks.verifyObserver(observerPool)]);
  const fixture = {
    admin, sessions: issuerAccess(issuerPool), panel: operatorAccess(operatorPool),
    second: operatorAccess(secondPool), deliveries: deliveryAccess(observerPool),
  };
  await t.test('panel login cannot act as issuer', async () =>
    assert.rejects(verifyIssuer(operatorPool), { code: '42501' }));
  await t.test('issuer cannot read the panel queue', async () =>
    assert.rejects(operatorAccess(issuerPool).queue(digest()), { code: '42501' }));
  await t.test('issuer has no direct session access', async () =>
    assert.rejects(issuerPool.query('SELECT FROM firm_access.operator_sessions'), { code: '42501' }));
  await t.test('issuer cannot read protected session evidence', async () =>
    assert.rejects(issuerPool.query('SELECT id FROM protected_audit.operator_session_events'), { code: '42501' }));
  await t.test('unexpected issuer table grant fails startup', async () => {
    try {
      await admin.query(`GRANT SELECT ON protected_audit.operator_session_events TO ${issuer}`);
      await assert.rejects(verifyIssuer(issuerPool), /Operator issuer unavailable/);
    } finally {
      await admin.query(`REVOKE SELECT ON protected_audit.operator_session_events FROM ${issuer}`);
    }
  });
  await t.test('operator disabled while waiting cannot receive a session', child => disableWhileWaiting(child, fixture));
  await t.test('issuer rejects invalid sessions', child => deniedSessions(child, fixture));
  await t.test('session rotation and sign-out', child => rotation(child, fixture));
  await t.test('proof ordering at sign-out', child => afterSignOut(child, fixture));
  await t.test('concurrent requests for the same proof', child => concurrentProof(child, fixture));
  await t.test('audit failure rolls back rotation', child => receiptFailure(child, fixture));
  for (const [name, action] of [
    ['add approved firms', "SELECT firm_access.assign_synthetic(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)"],
    ['retire approved firms', "SELECT firm_access.retire_synthetic(NULL)"],
    ['read the underlying list', 'SELECT FROM firm_access.verification_requests'],
    ['read the protected evidence', 'SELECT FROM protected_audit.verification_events'],
  ]) {
    await t.test('named operator cannot ' + name, async () =>
      assert.rejects(operatorPool.query(action), { code: '42501' }));
  }
  await t.test('approved synthetic firms', async child =>
    checkVerifications(child, fixture, await registerOperator(child, admin)));
  await t.test('operator sign-in and revocation in Chromium', child => checkBrowser(child, fixture));
}

export { checkOperatorIssuer, registerOperator, login };
