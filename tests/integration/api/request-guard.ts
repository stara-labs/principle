import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type pg from 'pg';
import { withFirmAccess } from '../../../apps/api/src/request-guard.ts';
import { withRequestReader, type RequestFixture, type Session } from '../fixtures/access/request-reader.ts';
import { checkStaffIssue } from './staff-issue.ts';
import { checkSessionTime } from './session-time.ts';

const denied = [404, 'no-store', 'Unavailable'];
const own = [200, 'no-store', 'first'];
const other = [200, 'no-store', 'second'];
const self = [200, 'no-store', 'self'];

async function checkDirectoryAccess(t: TestContext, db: pg.Pool, fixture: RequestFixture) {
  const { home, foreign, get, service, calls, first, second } = fixture;
  const token = home.sessionToken;
  assert.deepEqual(await get(token), denied); // No default execution grant.
  await db.query('GRANT EXECUTE ON FUNCTION firm_access.request_context(bytea,text,uuid) TO request_reader');
  await assert.rejects(service.query('SELECT * FROM firm_access.sessions'), { code: '42501' });
  for (const missing of [undefined, 'invalid', home.membershipId, randomBytes(32).toString('base64url')]) {
    assert.deepEqual(await get(missing), denied);
  }
  await t.test('request-guard / no handler for invalid sessions', () => assert.equal(calls(), 0));
  assert.deepEqual(await get(token), own);
  assert.deepEqual(await get(foreign.sessionToken, second), other);
  for (const id of [second, randomUUID(), 'not-a-uuid']) assert.deepEqual(await get(token, id, home.organizationId), denied);
  assert.deepEqual(await get(foreign.sessionToken, first, foreign.organizationId), denied);

  // The callback gets the persisted membership. A denied mutation does not commit.
  const result = await withFirmAccess(service, token, 'read-staff-directory', home.organizationId, async (client, scope) => {
    await client.query("UPDATE public.fixture_records SET label = 'changed' WHERE organization_id = $1",
      [scope.organizationId]);
    return scope.membershipId === home.membershipId ? null : 'wrong membership';
  });
  await t.test('request-guard / neutral result', () => assert.equal(result, null));
  assert.deepEqual(await get(token), own);
  const context = await withFirmAccess(service, token, 'read-staff-directory', home.organizationId, async (_client, scope) => scope);
  await t.test('request-guard / server context', () => assert.deepEqual(context, { organizationId: home.organizationId, membershipId: home.membershipId }));
}

async function checkIssuerScope(db: pg.Pool, fixture: RequestFixture) {
  const { home, foreign, service } = fixture;
  const token = home.sessionToken;
  // This fixture substitutes a marker for the future issuance command. The
  // reader cannot call the internal guard or acquire this capability via a read.
  const digest = createHash('sha256').update(token).digest();
  await assert.rejects(service.query('SELECT * FROM firm_access.staff_invitation_actor($1,$2)',
    [digest, home.organizationId]), { code: '42501' });
  assert.equal((await service.query("SELECT * FROM firm_access.request_context($1,'invite-staff',$2)",
    [digest, home.organizationId])).rowCount, 0);
  await db.query(await readFile(new URL('../fixtures/access/invite-actor.sql', import.meta.url), 'utf8'));
  const probe = async (handle: string, firm: string, client: Pick<pg.PoolClient, 'query'> = service) => {
    const result = await client.query('SELECT firm_access.fixture_issue_probe($1,$2) AS allowed',
      [createHash('sha256').update(handle).digest(), firm]);
    return result.rows[0].allowed;
  };
  const markers = async () => (await db.query('SELECT firm, actor FROM firm_access.fixture_issuers')).rows;
  const tx = await service.connect();
  try {
    await tx.query('BEGIN');
    assert.equal(await probe(foreign.sessionToken, foreign.organizationId, tx), true);
    await tx.query('ROLLBACK');
  } finally {
    tx.release(true);
  }
  assert.deepEqual(await markers(), []);
  assert.equal(await probe(token, home.organizationId), true);
  const expected = [{ firm: home.organizationId, actor: home.membershipId }];
  assert.deepEqual(await markers(), expected);
  for (const target of [foreign.organizationId, randomUUID()]) assert.equal(await probe(token, target), null);
  assert.equal(await probe(foreign.sessionToken, home.organizationId), null);
  assert.equal(await probe(randomBytes(32).toString('base64url'), home.organizationId), null);
  return { probe, markers, expected };
}

type IssuerProbe = Awaited<ReturnType<typeof checkIssuerScope>>['probe'];

// Simulate independent stale sessions. Never move an expired deadline forward.
async function staleSession(db: pg.Pool, session: Session, start: string, idle: string, hard: string) {
  const value = randomBytes(32).toString('base64url');
  const digest = createHash('sha256').update(value).digest();
  await db.query(`INSERT INTO firm_access.sessions
    (token_hash, organization_id, membership_id, started_at, idle_until, hard_until)
    VALUES ($1, $2, $3, now() + $4::interval, now() + $5::interval, now() + $6::interval)`,
    [digest, session.organizationId, session.membershipId, start, idle, hard]);
  return { value, digest };
}

async function checkStaleSessions(db: pg.Pool, { get, home }: RequestFixture, probe: IssuerProbe) {
  const token = home.sessionToken;
  const extra = await staleSession(db, home, '0', '1 hour', '8 hours');
  assert.deepEqual(await get(extra.value), own);
  await db.query('UPDATE firm_access.sessions SET revoked_at = now() WHERE token_hash = $1', [extra.digest]);
  assert.deepEqual(await get(extra.value), denied);
  assert.equal(await probe(extra.value, home.organizationId), null);
  assert.deepEqual(await get(token), own);

  for (const [start, idle, hard] of [
    ['1 minute', '1 hour', '8 hours'],
    ['-1 hour', '0', '7 hours'],
    ['-8 hours', '5 minutes', '0'],
  ]) {
    const stale = await staleSession(db, home, start, idle, hard);
    assert.deepEqual(await get(stale.value), denied);
    assert.equal(await probe(stale.value, home.organizationId), null);
  }
}

// Hold the update until the competing request reaches its authorization check.
async function changeDuringRequest(db: pg.Pool, { home, get }: RequestFixture, probe: IssuerProbe,
  sql: string, target: string) {
  const token = home.sessionToken;
  const blocker = await db.connect();
  let waiting: Promise<unknown> | undefined;
  try {
    await blocker.query('BEGIN');
    await blocker.query(sql, [target]);
    const pending = get(token);
    const issuing = probe(token, home.organizationId);
    // Observe early failures and join both operations even if the lock check fails.
    waiting = Promise.allSettled([pending, issuing]);
    for (let i = 0; ; i++) {
      const wait = await db.query(`SELECT FROM pg_stat_activity WHERE usename = 'request_reader'
        AND wait_event_type = 'Lock' AND (query LIKE '%firm_access.request_context(%' OR query LIKE '%firm_access.fixture_issue_probe(%')`);
      if (wait.rowCount === 2) break;
      assert.ok(i < 100, 'expected the request to wait on authorization state');
      await delay(20);
    }
    await blocker.query('COMMIT');
    assert.deepEqual(await pending, denied);
    assert.equal(await issuing, null);
  } finally {
    blocker.release(true);
    await waiting;
  }
}

async function checkRoleAndTenantChanges(t: TestContext, db: pg.Pool, fixture: RequestFixture, probe: IssuerProbe) {
  const { home, foreign, get, service, first, second, calls } = fixture;
  const token = home.sessionToken;
  const digest = createHash('sha256').update(token).digest();
  const profile = (id: string) => get(token, first, id, '/profile');
  assert.deepEqual(await profile(home.membershipId), self);
  assert.deepEqual(await profile(foreign.membershipId), denied);
  assert.deepEqual(await get(token, first, foreign.organizationId), denied);
  assert.deepEqual(await get(token, first, 'not-a-uuid'), denied);
  for (const operation of ['session-time', 'continue-session', 'unknown', 'change-role', 'reset-mfa', 'read-own-profile ']) {
    const response = await service.query('SELECT * FROM firm_access.request_context($1,$2,$3)',
      [digest, operation, home.membershipId]);
    await t.test('request-guard / no unauthorized row ' + operation, () => assert.equal(response.rowCount, 0));
  }

  // Only this disposable fixture can represent non-initial roles before staff onboarding ships.
  await db.query('ALTER TABLE firm_access.memberships DROP CONSTRAINT memberships_role_check');
  await changeDuringRequest(db, fixture, probe, "UPDATE firm_access.memberships SET role = 'member' WHERE id = $1", home.membershipId);
  const before = calls();
  assert.equal(await probe(token, home.organizationId), null);
  assert.deepEqual(await get(token), denied);
  assert.deepEqual(await profile(foreign.membershipId), denied);
  assert.deepEqual(await profile(randomUUID()), denied);
  await t.test('request-guard / no extra handler call', () => assert.equal(calls(), before));
  assert.deepEqual(await profile(home.membershipId), self);
  assert.deepEqual(await get(foreign.sessionToken, second), other);
  await db.query("UPDATE firm_access.memberships SET role = 'unknown' WHERE id = $1", [home.membershipId]);
  assert.equal(await probe(token, home.organizationId), null);
  assert.deepEqual(await profile(home.membershipId), denied);
  assert.deepEqual(await get(token), denied);
  await db.query("UPDATE firm_access.memberships SET role = 'administrator' WHERE id = $1", [home.membershipId]);
  await db.query("ALTER TABLE firm_access.memberships ADD CONSTRAINT memberships_role_check CHECK (role = 'administrator')");
  const { rows: [mapping] } = await db.query('SELECT tenant FROM firm_access.identity_tenants WHERE organization_id = $1',
    [home.organizationId]);
  const setTenant = (tenant: string) => db.query('UPDATE firm_access.identity_tenants SET tenant = $1 WHERE organization_id = $2',
    [tenant, home.organizationId]);
  await setTenant('different-tenant');
  assert.equal(await probe(token, home.organizationId), null);
  assert.deepEqual(await get(token), denied);
  assert.deepEqual(await profile(home.membershipId), denied);
  await setTenant(mapping.tenant);
  assert.deepEqual(await get(token), own);
}

async function checkStandingChanges(db: pg.Pool, fixture: RequestFixture, probe: IssuerProbe) {
  const { home, foreign, get, second } = fixture;
  const token = home.sessionToken;
  // A freeze committed during authorization must win over the earlier session lookup.
  await changeDuringRequest(db, fixture, probe, 'UPDATE firm_access.organizations SET active = false WHERE id = $1', home.organizationId);
  assert.deepEqual(await get(token), denied);
  assert.deepEqual(await get(foreign.sessionToken, second), other);
  await db.query('UPDATE firm_access.organizations SET active = true WHERE id = $1', [home.organizationId]);
  assert.equal(await probe(token, home.organizationId), null);
  assert.deepEqual(await get(token), denied);

  await db.query('UPDATE firm_access.memberships SET active = false WHERE id = $1', [foreign.membershipId]);
  assert.deepEqual(await get(foreign.sessionToken, second), denied);
  // Even an erroneously unrevoked row cannot authorize an inactive membership.
  const stray = await staleSession(db, foreign, '0', '1 hour', '8 hours');
  assert.deepEqual(await get(stray.value, second), denied);
  assert.equal(await probe(stray.value, foreign.organizationId), null);
  await db.query('DELETE FROM firm_access.sessions WHERE token_hash = $1', [stray.digest]);
  await db.query('UPDATE firm_access.memberships SET active = true WHERE id = $1', [foreign.membershipId]);
  assert.deepEqual(await get(foreign.sessionToken, second), denied);
  assert.equal(await probe(foreign.sessionToken, foreign.organizationId), null);
}

async function checkRequestGuard(t: TestContext, db: pg.Pool, connection: string, home: Session, foreign: Session) {
  await withRequestReader(db, connection, home, foreign, async fixture => {
    await checkDirectoryAccess(t, db, fixture);
    const { probe, markers, expected } = await checkIssuerScope(db, fixture);
    await checkSessionTime(t, db, fixture.service, home, foreign.membershipId);
    await checkStaffIssue(t, db, connection, home, foreign);

    // Revocation, role changes and a firm freeze share the original sessions.
    await checkStaleSessions(db, fixture, probe);
    await checkRoleAndTenantChanges(t, db, fixture, probe);
    await checkStandingChanges(db, fixture, probe);
    assert.deepEqual(await markers(), expected);
  });
}

export { checkRequestGuard };
