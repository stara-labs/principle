import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import {
  continueIdleSession, readSessionTime, runScopedRead,
  type ReadCapability, type ScopedRead,
} from './database/session.repository.ts';

function sessionDigest(token: unknown) {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token)
    ? createHash('sha256').update(token).digest() : null;
}

async function sessionTime(pool: Pool, token: unknown, membership: unknown) {
  const digest = sessionDigest(token);
  if (!digest || typeof membership !== 'string') return null;
  return readSessionTime(pool, digest, membership);
}

// Only a trusted handler for an explicit user action may select this command.
async function continueSession(pool: Pool, token: unknown, membership: unknown) {
  const digest = sessionDigest(token);
  if (!digest || typeof membership !== 'string') return null;
  return continueIdleSession(pool, digest, membership);
}

// Only trusted feature code supplies the operation. Scope every resource query
// by the verified Organization on this client, inside the same transaction.
async function withFirmAccess<T>(pool: Pool, token: unknown, capability: ReadCapability,
  target: unknown, operation: ScopedRead<T>): Promise<T | null> {
  const digest = sessionDigest(token);
  if (!digest || typeof target !== 'string' ||
      (capability !== 'read-own-profile' && capability !== 'read-staff-directory')) return null;
  return runScopedRead(pool, digest, capability, target, operation);
}

export { sessionDigest, sessionTime, continueSession, withFirmAccess };
