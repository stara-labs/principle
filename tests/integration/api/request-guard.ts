import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { withFirmAccess } from '../../../apps/api/private/request-guard.ts';

type Session = { organizationId: string; membershipId: string; sessionToken: string };

export async function checkRequestGuard(db: pg.Pool, connection: string, a: Session, b: Session) {
  const url = new URL(connection);
  url.username = 'request_reader';
  url.password = randomUUID();
  const migration = await readFile(new URL('../../../apps/api/private/request-guard.sql', import.meta.url), 'utf8');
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
    const id = new URL(req.url!, 'http://localhost').searchParams.get('record');
    const record = await withFirmAccess(service, req.headers['x-session'], async (client, scope) => {
      calls++;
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
    const get = async (token?: string, record = first) => {
      const url = new URL('http://127.0.0.1:' + address.port);
      url.search = new URLSearchParams({ record, organization: b.organizationId, membership: b.membershipId }).toString();
      const response = await fetch(url, {
        headers: { 'x-organization': b.organizationId, ...(token ? { 'x-session': token } : {}) },
        signal: AbortSignal.timeout(5000),
      });
      return [response.status, response.headers.get('cache-control'), await response.text()];
    };
    const denied = [404, 'no-store', 'Unavailable'];
    const own = [200, 'no-store', 'first'];
    const other = [200, 'no-store', 'second'];
    const token = a.sessionToken;
    assert.deepEqual(await get(token), denied); // No default execution grant.
    await db.query('GRANT EXECUTE ON FUNCTION firm_access.request_context(bytea) TO request_reader');
    await assert.rejects(service.query('SELECT * FROM firm_access.sessions'), { code: '42501' });
    for (const missing of [undefined, 'invalid', a.membershipId, randomBytes(32).toString('base64url')]) {
      assert.deepEqual(await get(missing), denied);
    }
    assert.equal(calls, 0);
    assert.deepEqual(await get(token), own);
    assert.deepEqual(await get(b.sessionToken, second), other);
    for (const id of [second, randomUUID(), 'not-a-uuid']) assert.deepEqual(await get(token, id), denied);
    assert.deepEqual(await get(b.sessionToken, first), denied);

    // The callback gets the persisted membership. A denied mutation does not commit.
    const result = await withFirmAccess(service, token, async (client, scope) => {
      await client.query("UPDATE public.fixture_records SET label = 'changed' WHERE organization_id = $1",
        [scope.organizationId]);
      return scope.membershipId === a.membershipId ? null : 'wrong membership';
    });
    assert.equal(result, null);
    assert.deepEqual(await get(token), own);
    const context = await withFirmAccess(service, token, async (_client, scope) => scope);
    assert.deepEqual(context, { organizationId: a.organizationId, membershipId: a.membershipId });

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
    assert.deepEqual(await get(token), own);

    for (const [start, idle, hard] of [
      ['1 minute', '1 hour', '8 hours'],
      ['-1 hour', '0', '7 hours'],
      ['-8 hours', '5 minutes', '0'],
    ]) {
      const stale = await staleSession(a, start, idle, hard);
      assert.deepEqual(await get(stale.value), denied);
    }

    // A freeze committed during authorization must win over the earlier session lookup.
    const blocker = await db.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('UPDATE firm_access.organizations SET active = false WHERE id = $1', [a.organizationId]);
      const pending = get(token);
      for (let i = 0; ; i++) {
        const wait = await db.query(`SELECT FROM pg_stat_activity WHERE usename = 'request_reader'
          AND wait_event_type = 'Lock' AND query LIKE '%firm_access.request_context(%'`);
        if (wait.rowCount) break;
        assert.ok(i < 100, 'expected the request to wait on authorization state');
        await delay(20);
      }
      await blocker.query('COMMIT');
      assert.deepEqual(await pending, denied);
    } finally {
      blocker.release(true);
    }
    assert.deepEqual(await get(token), denied);
    assert.deepEqual(await get(b.sessionToken, second), other);
    await db.query('UPDATE firm_access.organizations SET active = true WHERE id = $1', [a.organizationId]);
    assert.deepEqual(await get(token), denied);

    await db.query('UPDATE firm_access.memberships SET active = false WHERE id = $1', [b.membershipId]);
    assert.deepEqual(await get(b.sessionToken, second), denied);
    // Even an erroneously unrevoked row cannot authorize an inactive membership.
    const stray = await staleSession(b, '0', '1 hour', '8 hours');
    assert.deepEqual(await get(stray.value, second), denied);
    await db.query('DELETE FROM firm_access.sessions WHERE token_hash = $1', [stray.digest]);
    await db.query('UPDATE firm_access.memberships SET active = true WHERE id = $1', [b.membershipId]);
    assert.deepEqual(await get(b.sessionToken, second), denied);
  } finally {
    server.closeAllConnections();
    await server[Symbol.asyncDispose]();
    await service.end();
  }
}
