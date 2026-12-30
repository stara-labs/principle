import { readFile } from 'node:fs/promises';
import type { Pool } from 'pg';

type Viewer = { subject: string; email: string; cookie?: Buffer; clientIp?: string };
type Operation = 'list' | 'invite' | 'resend' | 'cancel' | 'reset' | 'forgot' | 'suspend' | 'restore' | 'revoke'
  | 'withdraw' | 'review_renewal' | 'renew' | 'setup_unknown' | 'claim' | 'activated' | 'accepted' | 'unknown' | 'failed' | 'reset_sent' | 'reset_unknown';
type Action = {
  op: Operation; recipient: string; reason: string;
  label?: string; challenge?: Buffer; attempt?: string; expected?: string;
};

async function accountStore(pool: Pool) {
  const [sql, verify] = await Promise.all(['account.sql','verify.sql'].map(name =>
    readFile(new URL(name, import.meta.url), 'utf8')));
  const { rows: checks } = await pool.query(verify);
  if (checks.length !== 1 || checks[0].valid !== true) throw new Error('Account permissions unavailable');
  return async (viewer: Viewer, action: Action) => {
    const { op, recipient, reason, label, challenge, attempt } = action;
    const { rows } = await pool.query<{ result: Record<string, unknown> | null }>(sql, [
      op, viewer.subject, viewer.email, viewer.cookie, recipient, label, challenge, attempt, reason, action.expected,
    ]);
    if (rows.length !== 1) throw new Error('Unknown account change');
    return rows[0].result;
  };
}

export { accountStore };
export type { Action, Viewer };
