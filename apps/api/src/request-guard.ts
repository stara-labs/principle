import { createHash } from 'node:crypto';
import type pg from 'pg';

type FirmScope = Readonly<{ organizationId: string; membershipId: string }>;

function sessionDigest(token: unknown) {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token)
    ? createHash('sha256').update(token).digest() : null;
}

type SessionTime = Readonly<{ remainingMs: number; deadline: 'idle' | 'absolute' }>;

async function measure(pool: pg.Pool, token: unknown, membership: unknown, sql: string): Promise<SessionTime | null> {
  const digest = sessionDigest(token);
  if (!digest || typeof membership !== 'string') return null;
  try {
    // Single autocommit statement. An uncertain continuation is never replayed.
    const { rows } = await pool.query(sql, [digest, membership]);
    const row = rows[0];
    if (rows.length !== 1 || !Number.isInteger(row.remaining_ms) || row.remaining_ms <= 0
      || row.remaining_ms > 3_600_000 || !['idle', 'absolute'].includes(row.deadline)) return null;
    return { remainingMs: row.remaining_ms, deadline: row.deadline };
  } catch {
    return null;
  }
}

function sessionTime(pool: pg.Pool, token: unknown, membership: unknown) {
  return measure(pool, token, membership, 'SELECT * FROM firm_access.session_time($1, $2)');
}

// Only a trusted handler for an explicit user action may select this command.
function continueSession(pool: pg.Pool, token: unknown, membership: unknown) {
  return measure(pool, token, membership, 'SELECT * FROM firm_access.continue_session($1, $2)');
}

// Only trusted feature code supplies the operation. Scope every resource query
// by the verified Organization on this client, inside the same transaction.
async function withFirmAccess<T>(
  pool: pg.Pool,
  token: unknown,
  capability: 'read-own-profile' | 'read-staff-directory',
  target: unknown,
  operation: (client: Pick<pg.PoolClient, 'query'>, scope: FirmScope) => Promise<T | null>,
): Promise<T | null> {
  const digest = sessionDigest(token);
  if (!digest) return null;
  if (typeof target !== 'string' || typeof capability !== 'string') return null;
  let client: pg.PoolClient | undefined;
  let discard = true;
  let disconnected = false;
  const onError = () => { disconnected = true; };
  try {
    client = await pool.connect();
    client.on('error', onError);
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const { rows } = await client.query('SELECT * FROM firm_access.request_context($1, $2, $3)', [digest, capability, target]);
    const row = rows[0];
    if (rows.length !== 1 || !row.organization_id || !row.membership_id) {
      await client.query('ROLLBACK');
      discard = false;
      return null;
    }
    const result = await operation(client, Object.freeze({
      organizationId: row.organization_id, membershipId: row.membership_id,
    }));
    const end = await client.query(result == null ? 'ROLLBACK' : 'COMMIT');
    discard = false;
    return !disconnected && end.command === 'COMMIT' ? result : null;
  } catch {
    // Closing a failed connection rolls back open work. No diagnostics or credentials escape.
    return null;
  } finally {
    client?.off('error', onError);
    client?.release(discard || disconnected);
  }
}

export {
  sessionDigest,
  sessionTime,
  continueSession,
  withFirmAccess,
};
