import { createHash } from 'node:crypto';
import type pg from 'pg';

type FirmScope = Readonly<{ organizationId: string; membershipId: string }>;

// Only trusted feature code supplies the operation. Scope every resource query
// by the verified Organization on this client, inside the same transaction.
export async function withFirmAccess<T>(
  pool: pg.Pool,
  token: unknown,
  capability: 'read-own-profile' | 'read-staff-directory',
  target: unknown,
  operation: (client: Pick<pg.PoolClient, 'query'>, scope: FirmScope) => Promise<T | null>,
): Promise<T | null> {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  if (typeof target !== 'string' || typeof capability !== 'string') return null;
  const digest = createHash('sha256').update(token).digest();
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
