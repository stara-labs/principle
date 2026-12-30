import { readFile } from 'node:fs/promises';
import type { Pool } from 'pg';

type Viewer = { subject: string; email: string; cookie?: Buffer };
type Operation = 'list' | 'invite' | 'resend' | 'cancel' | 'reset' | 'forgot' | 'suspend' | 'restore' | 'revoke'
  | 'renew' | 'setup_unknown' | 'claim' | 'activated' | 'accepted' | 'unknown' | 'failed' | 'reset_sent' | 'reset_unknown';
type Action = {
  op: Operation; recipient: string; reason: string;
  label?: string; challenge?: Buffer; attempt?: string; expected?: string;
};

async function accountStore(pool: Pool) {
  const sql = await readFile(new URL('./account.sql', import.meta.url), 'utf8');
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
