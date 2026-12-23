import type { Pool, PoolClient } from 'pg';
import { identifier } from './identifier.ts';
import { loadStatements } from './statements.ts';

const statements = await loadStatements(
  'session-time', 'continue-session', 'request-context',
);

type SessionTime = Readonly<{ remainingMs: number; deadline: 'idle' | 'absolute' }>;
type ReadCapability = 'read-own-profile' | 'read-staff-directory';
type FirmScope = Readonly<{ organizationId: string; membershipId: string }>;
type ScopedRead<T> = (client: Pick<PoolClient, 'query'>, scope: FirmScope) => Promise<T | null>;

// A single autocommit statement. An uncertain continuation is never replayed.
async function measure(pool: Pool, digest: Buffer, membership: string,
  operation: 'session-time' | 'continue-session'): Promise<SessionTime | null> {
  try {
    const { rows } = await pool.query<Record<string, unknown>>(statements[operation], [digest, membership]);
    if (rows.length !== 1) return null;
    const { remaining_ms: remainingMs, deadline } = rows[0];
    if (typeof remainingMs !== 'number' || !Number.isInteger(remainingMs) || remainingMs <= 0 ||
        remainingMs > 3_600_000 || (deadline !== 'idle' && deadline !== 'absolute')) return null;
    return { remainingMs, deadline };
  } catch {
    return null;
  }
}

function readSessionTime(pool: Pool, digest: Buffer, membership: string) {
  return measure(pool, digest, membership, 'session-time');
}

function continueIdleSession(pool: Pool, digest: Buffer, membership: string) {
  return measure(pool, digest, membership, 'continue-session');
}

function verifiedScope(rows: Record<string, unknown>[], capability: ReadCapability, target: string) {
  const scope = rows.length === 1 ? rows[0] : undefined;
  const organizationId = scope?.organization_id;
  const membershipId = scope?.membership_id;
  if (!identifier(organizationId) || !identifier(membershipId)) return null;
  const authorizedTarget = capability === 'read-own-profile' ? membershipId : organizationId;
  if (authorizedTarget !== target.toLowerCase()) return null;
  return Object.freeze({ organizationId, membershipId });
}

// Keep the guard's locks until this same client commits the authorized operation.
async function runScopedRead<T>(pool: Pool, digest: Buffer, capability: ReadCapability,
  target: string, operation: ScopedRead<T>): Promise<T | null> {
  let client: PoolClient | undefined;
  let discard = true;
  let disconnected = false;
  const onError = () => { disconnected = true; };
  try {
    client = await pool.connect();
    client.on('error', onError);
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const { rows } = await client.query<Record<string, unknown>>(
      statements['request-context'],
      [digest, capability, target]);
    const scope = verifiedScope(rows, capability, target);
    if (!scope) {
      await client.query('ROLLBACK');
      discard = false;
      return null;
    }
    const result = await operation(client, scope);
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

export { readSessionTime, continueIdleSession, runScopedRead };
export type { ReadCapability, ScopedRead };
