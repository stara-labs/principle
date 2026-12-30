import { readFile } from 'node:fs/promises';
import type { Pool } from 'pg';
import type { OperatorBinding } from '../profile.ts';

async function loadStatements() {
  const [verify, issue, revoke, directory] = await Promise.all(['verify', 'issue', 'revoke', 'directory'].map(async name => {
    const sql = await readFile(new URL(name + '.sql', import.meta.url), 'utf8');
    if (!sql.trim()) throw new Error('Missing operator identity statement');
    return sql;
  }));
  return { verify, issue, revoke, directory };
}

// Keep file errors inside the identity service's bounded startup handler.
let pending: ReturnType<typeof loadStatements> | undefined;
function statements() {
  return pending ??= loadStatements();
}

async function verifyIssuer(pool: Pool) {
  const { verify } = await statements();
  const { rows } = await pool.query<{ valid: unknown }>(verify);
  if (rows.length !== 1 || rows[0].valid !== true) throw new Error('Operator issuer unavailable');
}

// The service verifies IAP subject and tenant UID. Only the registered
// operator and the cookie digest cross the database boundary.
function issuerAccess(pool: Pool) {
  async function change(sql: string, values: (string | Buffer | number)[]) {
    const { rows } = await pool.query<{ changed: unknown }>(sql, values);
    if (rows.length !== 1 || typeof rows[0].changed !== 'boolean') {
      throw new Error('Unconfirmed operator session change');
    }
    return rows[0].changed;
  }

  return {
    async directory(subject: string, email: string): Promise<OperatorBinding | undefined> {
      const { directory } = await statements();
      const { rows } = await pool.query(directory, [subject, email]);
      const entry = rows[0]?.binding;
      if (rows.length !== 1 || !entry || entry.email !== email || entry.subject !== subject) return undefined;
      if (typeof entry.uid !== 'string' || !entry.uid || typeof entry.actor !== 'string') return undefined;
      if (!['directory','principle_staging_operator_primary','principle_staging_operator_backup'].includes(entry.user)) return undefined;
      return { subject, email, uid: entry.uid, actor: entry.actor, user: entry.user,
        enrollmentDeadline: entry.setupExpiresAt ?? undefined, setupExpiresAt: entry.setupExpiresAt ?? undefined };
    },
    async issue({ actor, user, email, enrollmentDeadline }: OperatorBinding, digest: Buffer, authTime: number, expiresAt: number) {
      if (!Number.isSafeInteger(authTime) || !Number.isSafeInteger(expiresAt)) return false;
      const { issue } = await statements();
      const operation = enrollmentDeadline === undefined ? 'issue' : 'enrolled:' + enrollmentDeadline;
      return change(issue, [actor, user, email, digest, authTime, expiresAt, operation]);
    },
    async revoke({ actor, user, email }: OperatorBinding, digest: Buffer) {
      const { revoke } = await statements();
      return change(revoke, [actor, user, email, digest]);
    },
  };
}

export { issuerAccess, verifyIssuer };
