import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { checkStaffIssue } from './staff-issue.ts';
import { checkSessionTime } from './session-time.ts';
import { withFirmAccess } from '../../../apps/api/src/request-guard.ts';

type Session = { organizationId: string; membershipId: string; sessionToken: string };

export async function checkRequestGuard(t: TestContext, db: pg.Pool, connection: string, a: Session, b: Session) {
  const url = new URL(connection);
  url.username = 'request_reader';
  url.password = randomUUID();
  const migration = await readFile(new URL('../../../deploy/database/migrations/003-staff-invitations/request-guard.sql', import.meta.url), 'utf8');
  await db.query(`
    SET ROLE access_owner;
    ${migration}
    RESET ROLE;
    CREATE ROLE request_reader LOGIN PASSWORD '${url.password}';
    GRANT USAGE ON SCHEMA firm_access TO request_reader;
    CREATE TABLE public.fixture_records (id uuid PRIMARY KEY, organization_id uuid NOT NULL, label text NOT NULL);
    GRANT SELECT, UPDATE (label) ON public.fixture_records TO request_reader;
  `);
  const first = randomUUID();
  const second = randomUUID();
  await db.query("INSERT INTO public.fixture_records VALUES ($1, $2, 'first'), ($3, $4, 'second')",
    [first, a.organizationId, second, b.organizationId]);

  // Only this loopback fixture has a protected endpoint. The resource ID is untrusted.
  const service = new pg.Pool({ connectionString: url.href });
  let calls = 0;
  const server = createServer(async (req, res) => {
    const request = new URL(req.url!, 'http://localhost');
    const id = request.searchParams.get('record');
    const target = request.searchParams.get('target');
    const capability = request.pathname === '/profile' ? 'read-own-profile' : 'read-staff-directory';
    const record = await withFirmAccess(service, req.headers['x-session'], capability, target, async (client, scope) => {
      calls++;
      if (capability === 'read-own-profile') return 'self';
      const { rows } = await client.query(
        'SELECT label FROM public.fixture_records WHERE organization_id = $1 AND id = $2',
        [scope.organizationId, id]);
      return rows[0]?.label ?? null;
    });
    res.writeHead(record === null ? 404 : 200, { 'Cache-Control': 'no-store' });
    res.end(record ?? 'Unavailable');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const get = async (token?: string, record: string = first,
      target = record === second ? b.organizationId : a.organizationId, path = '/directory') => {
      const url = new URL('http://127.0.0.1:' + address.port + path);
      url.search = new URLSearchParams({ record, target, organization: b.organizationId, membership: b.membershipId }).toString();
      const response = await fetch(url, {
        headers: { 'x-role': 'administrator', 'x-organization': b.organizationId, ...(token ? { 'x-session': token } : {}) },
        signal: AbortSignal.timeout(5000),
      });
      return [response.status, response.headers.get('cache-control'), await response.text()];
    };
    const denied = [404, 'no-store', 'Unavailable'];
    const own = [200, 'no-store', 'first'];
    const other = [200, 'no-store', 'second'];
    const token = a.sessionToken;
    assert.deepEqual(await get(token), denied); // No default execution grant.
    await db.query('GRANT EXECUTE ON FUNCTION firm_access.request_context(bytea,text,uuid) TO request_reader');
    await assert.rejects(service.query('SELECT * FROM firm_access.sessions'), { code: '42501' });
    for (const missing of [undefined, 'invalid', a.membershipId, randomBytes(32).toString('base64url')]) {
      assert.deepEqual(await get(missing), denied);
    }
    await t.test('request-guard / no handler for invalid sessions', () => assert.equal(calls, 0));
    assert.deepEqual(await get(token), own);
    assert.deepEqual(await get(b.sessionToken, second), other);
    for (const id of [second, randomUUID(), 'not-a-uuid']) assert.deepEqual(await get(token, id, a.organizationId), denied);
    assert.deepEqual(await get(b.sessionToken, first, b.organizationId), denied);

    // The callback gets the persisted membership. A denied mutation does not commit.
    const result = await withFirmAccess(service, token, 'read-staff-directory', a.organizationId, async (client, scope) => {
      await client.query("UPDATE public.fixture_records SET label = 'changed' WHERE organization_id = $1",
        [scope.organizationId]);
      return scope.membershipId === a.membershipId ? null : 'wrong membership';
    });
    await t.test('request-guard / neutral result', () => assert.equal(result, null));
    assert.deepEqual(await get(token), own);
    const context = await withFirmAccess(service, token, 'read-staff-directory', a.organizationId, async (_client, scope) => scope);
    await t.test('request-guard / server context', () => assert.deepEqual(context, { organizationId: a.organizationId, membershipId: a.membershipId }));

    // This fixture substitutes a marker for the future issuance command. The
    // reader cannot call the internal guard or acquire this capability via a read.
    const digest = createHash('sha256').update(token).digest();
    await assert.rejects(service.query('SELECT * FROM firm_access.staff_invitation_actor($1,$2)',
      [digest, a.organizationId]), { code: '42501' });
    assert.equal((await service.query("SELECT * FROM firm_access.request_context($1,'invite-staff',$2)",
      [digest, a.organizationId])).rowCount, 0);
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
      assert.equal(await probe(b.sessionToken, b.organizationId, tx), true);
      await tx.query('ROLLBACK');
    } finally {
      tx.release(true);
    }
    assert.deepEqual(await markers(), []);
    assert.equal(await probe(token, a.organizationId), true);
    const expected = [{ firm: a.organizationId, actor: a.membershipId }];
    assert.deepEqual(await markers(), expected);
    for (const target of [b.organizationId, randomUUID()]) assert.equal(await probe(token, target), null);
    assert.equal(await probe(b.sessionToken, a.organizationId), null);
    assert.equal(await probe(randomBytes(32).toString('base64url'), a.organizationId), null);

    await checkSessionTime(t, db, service, a, b.membershipId);
    await checkStaffIssue(t, db, connection, a, b);

    // Simulate independent stale sessions. Never move an expired deadline forward.
    const staleSession = async (session: Session, start: string, idle: string, hard: string) => {
      const value = randomBytes(32).toString('base64url');
      const digest = createHash('sha256').update(value).digest();
      await db.query(`INSERT INTO firm_access.sessions
        (token_hash, organization_id, membership_id, started_at, idle_until, hard_until)
        VALUES ($1, $2, $3, now() + $4::interval, now() + $5::interval, now() + $6::interval)`,
        [digest, session.organizationId, session.membershipId, start, idle, hard]);
      return { value, digest };
    };
    const extra = await staleSession(a, '0', '1 hour', '8 hours');
    assert.deepEqual(await get(extra.value), own);
    await db.query('UPDATE firm_access.sessions SET revoked_at = now() WHERE token_hash = $1', [extra.digest]);
    assert.deepEqual(await get(extra.value), denied);
    assert.equal(await probe(extra.value, a.organizationId), null);
    assert.deepEqual(await get(token), own);

    for (const [start, idle, hard] of [
      ['1 minute', '1 hour', '8 hours'],
      ['-1 hour', '0', '7 hours'],
      ['-8 hours', '5 minutes', '0'],
    ]) {
      const stale = await staleSession(a, start, idle, hard);
      assert.deepEqual(await get(stale.value), denied);
      assert.equal(await probe(stale.value, a.organizationId), null);
    }

    // Hold the update until the competing request reaches its authorization check.
    const changeDuringRequest = async (sql: string, target: string) => {
      const blocker = await db.connect();
      try {
        await blocker.query('BEGIN');
        await blocker.query(sql, [target]);
        const pending = get(token);
        const issuing = probe(token, a.organizationId);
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
      }
    };
    const profile = (id: string) => get(token, first, id, '/profile');
    const self = [200, 'no-store', 'self'];
    assert.deepEqual(await profile(a.membershipId), self);
    assert.deepEqual(await profile(b.membershipId), denied);
    assert.deepEqual(await get(token, first, b.organizationId), denied);
    assert.deepEqual(await get(token, first, 'not-a-uuid'), denied);
    for (const operation of ['session-time', 'continue-session', 'unknown', 'change-role', 'reset-mfa', 'read-own-profile ']) {
      const response = await service.query('SELECT * FROM firm_access.request_context($1,$2,$3)',
        [digest, operation, a.membershipId]);
      await t.test('request-guard / no unauthorized row ' + operation, () => assert.equal(response.rowCount, 0));
    }

    // Only this disposable fixture can represent non-initial roles before staff onboarding ships.
    await db.query('ALTER TABLE firm_access.memberships DROP CONSTRAINT memberships_role_check');
    await changeDuringRequest("UPDATE firm_access.memberships SET role = 'member' WHERE id = $1", a.membershipId);
    const before = calls;
    assert.equal(await probe(token, a.organizationId), null);
    assert.deepEqual(await get(token), denied);
    assert.deepEqual(await profile(b.membershipId), denied);
    assert.deepEqual(await profile(randomUUID()), denied);
    await t.test('request-guard / no extra handler call', () => assert.equal(calls, before));
    assert.deepEqual(await profile(a.membershipId), self);
    assert.deepEqual(await get(b.sessionToken, second), other);
    await db.query("UPDATE firm_access.memberships SET role = 'unknown' WHERE id = $1", [a.membershipId]);
    assert.equal(await probe(token, a.organizationId), null);
    assert.deepEqual(await profile(a.membershipId), denied);
    assert.deepEqual(await get(token), denied);
    await db.query("UPDATE firm_access.memberships SET role = 'administrator' WHERE id = $1", [a.membershipId]);
    await db.query("ALTER TABLE firm_access.memberships ADD CONSTRAINT memberships_role_check CHECK (role = 'administrator')");
    const { rows: [mapping] } = await db.query('SELECT tenant FROM firm_access.identity_tenants WHERE organization_id = $1',
      [a.organizationId]);
    const setTenant = (tenant: string) => db.query('UPDATE firm_access.identity_tenants SET tenant = $1 WHERE organization_id = $2',
      [tenant, a.organizationId]);
    await setTenant('different-tenant');
    assert.equal(await probe(token, a.organizationId), null);
    assert.deepEqual(await get(token), denied);
    assert.deepEqual(await profile(a.membershipId), denied);
    await setTenant(mapping.tenant);
    assert.deepEqual(await get(token), own);

    // A freeze committed during authorization must win over the earlier session lookup.
    await changeDuringRequest('UPDATE firm_access.organizations SET active = false WHERE id = $1', a.organizationId);
    assert.deepEqual(await get(token), denied);
    assert.deepEqual(await get(b.sessionToken, second), other);
    await db.query('UPDATE firm_access.organizations SET active = true WHERE id = $1', [a.organizationId]);
    assert.equal(await probe(token, a.organizationId), null);
    assert.deepEqual(await get(token), denied);

    await db.query('UPDATE firm_access.memberships SET active = false WHERE id = $1', [b.membershipId]);
    assert.deepEqual(await get(b.sessionToken, second), denied);
    // Even an erroneously unrevoked row cannot authorize an inactive membership.
    const stray = await staleSession(b, '0', '1 hour', '8 hours');
    assert.deepEqual(await get(stray.value, second), denied);
    assert.equal(await probe(stray.value, b.organizationId), null);
    await db.query('DELETE FROM firm_access.sessions WHERE token_hash = $1', [stray.digest]);
    await db.query('UPDATE firm_access.memberships SET active = true WHERE id = $1', [b.membershipId]);
    assert.deepEqual(await get(b.sessionToken, second), denied);
    assert.equal(await probe(b.sessionToken, b.organizationId), null);
    assert.deepEqual(await markers(), expected);
  } finally {
    server.closeAllConnections();
    await server[Symbol.asyncDispose]();
    await service.end();
  }
}
