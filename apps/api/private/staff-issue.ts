import type pg from 'pg';
import { sessionDigest } from './request-guard.ts';

type Delivery = 'sent' | 'failed' | 'unknown';
type Status = Readonly<{ reference: string; expiresAt: Date; delivery: Delivery }>;
type SyntheticSender = (email: string, reference: string) => Promise<Delivery>;

// Private synthetic seam only. Both pools use independent autocommit statements.
// The caller retains one request ID across retries, including a lost response.
export async function issueStaffInvitation(issuer: pg.Pool, observer: pg.Pool, send: SyntheticSender,
  session: unknown, firm: string, requestId: string, email: string): Promise<Status | null> {
  try {
    if (typeof firm !== 'string' || typeof requestId !== 'string' || typeof email !== 'string') return null;
    const digest = sessionDigest(session);
    const { rows } = await issuer.query(
      'SELECT * FROM firm_access.issue_staff($1,$2,$3,$4)', [digest, firm, requestId, email]);
    if (rows.length !== 1) return null;
    const { reference, expires_at: expiresAt, delivery, dispatch } = rows[0];
    if (!dispatch) return { reference, expiresAt, delivery };

    // Only the creation response carries the internal attempt identifier.
    // Even if the sender accepted before losing its reply, never send again.
    let result: Delivery = 'unknown';
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<Delivery>(resolve => {
        timer = setTimeout(() => resolve('unknown'), 3000);
      });
      const response = await Promise.race([send(email, reference), timeout]);
      if (response === 'sent' || response === 'failed') result = response;
    } catch {
      // Never persist sender diagnostics or infer non-delivery from an exception.
    } finally {
      clearTimeout(timer);
    }
    try {
      const recorded = await observer.query('SELECT firm_access.finish_staff_send($1,$2) AS outcome',
        [dispatch, result]);
      result = recorded.rows[0]?.outcome ?? 'unknown';
    } catch {
      result = 'unknown';
    }
    return { reference, expiresAt, delivery: result };
  } catch {
    return null;
  }
}
