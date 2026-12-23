import { addSecondAdmin } from './second-admin.ts';
import { enableTestFeatures } from './test-features.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import pg from 'pg';
import { withFirmAccess } from '../../../../apps/api/src/request-guard.ts';

type Session = { organizationId: string; membershipId: string; sessionToken: string };

async function installReader(db: pg.Pool, connection: string, home: Session, foreign: Session) {
  const url = new URL(connection);
  url.username = 'request_reader';
  url.password = randomUUID();
  await db.query(`
    CREATE ROLE request_reader LOGIN PASSWORD '${url.password}';
    GRANT USAGE ON SCHEMA firm_access TO request_reader;
    CREATE TABLE public.fixture_records (id uuid PRIMARY KEY, organization_id uuid NOT NULL, label text NOT NULL);
    GRANT SELECT, UPDATE (label) ON public.fixture_records TO request_reader;
  `);
  for (const session of [home, foreign]) {
    await enableTestFeatures(db, session.organizationId, ['staffInvitations']);
    await addSecondAdmin(db, session.membershipId);
  }
  const first = randomUUID();
  const second = randomUUID();
  await db.query("INSERT INTO public.fixture_records VALUES ($1, $2, 'first'), ($3, $4, 'second')",
    [first, home.organizationId, second, foreign.organizationId]);
  return { first, second, service: new pg.Pool({ connectionString: url.href }) };
}

type Reader = Awaited<ReturnType<typeof installReader>>;

// Only this loopback fixture has a protected endpoint. The resource ID is untrusted.
function guardedServer(service: pg.Pool) {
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
  return { server, calls: () => calls };
}

async function openReader(reader: Reader, home: Session, foreign: Session) {
  const { first, second, service } = reader;
  const { server, calls } = guardedServer(service);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const get = async (token?: string, record: string = first,
      target = record === second ? foreign.organizationId : home.organizationId, path = '/directory') => {
      const url = new URL('http://127.0.0.1:' + address.port + path);
      url.search = new URLSearchParams({ record, target, organization: foreign.organizationId, membership: foreign.membershipId }).toString();
      const response = await fetch(url, {
        headers: { 'x-role': 'administrator', 'x-organization': foreign.organizationId, ...(token ? { 'x-session': token } : {}) },
        signal: AbortSignal.timeout(5000),
      });
      return [response.status, response.headers.get('cache-control'), await response.text()];
    };
    return { first, second, home, foreign, service, server, calls, get };
  } catch (error) {
    await server[Symbol.asyncDispose]();
    throw error;
  }
}

type RequestFixture = Awaited<ReturnType<typeof openReader>>;

async function withRequestReader(db: pg.Pool, connection: string, home: Session, foreign: Session,
  check: (fixture: RequestFixture) => Promise<void>) {
  const reader = await installReader(db, connection, home, foreign);
  try {
    const fixture = await openReader(reader, home, foreign);
    try {
      await check(fixture);
    } finally {
      const disposed = fixture.server[Symbol.asyncDispose]();
      fixture.server.closeAllConnections();
      await disposed;
    }
  } finally {
    await reader.service.end();
  }
}

export { withRequestReader };
export type { RequestFixture, Session };
