import type pg from 'pg';
import { sessionDigest } from './request-guard.ts';

type Delivery = 'sent' | 'failed' | 'unknown';
type Status = Readonly<{ reference: string; expiresAt: Date; delivery: Delivery }>;
type SyntheticSender = (email: string, reference: string) => Promise<Delivery>;

// Private synthetic seam only. Both pools use independent autocommit statements.
// The caller retains one request ID across retries, including a lost response.
export async function issueStaffInvitation(issuer: pg.Pool, observer: pg.Pool, send: SyntheticSender,
  session: unknown, firm: string, requestId: string, email: string): Promise<Status | null> {
  return act(issuer, observer, send, session, firm, requestId, 'issue', null, email);
}

export function resendStaffInvitation(issuer: pg.Pool, observer: pg.Pool, send: SyntheticSender,
  session: unknown, firm: string, requestId: string, reference: string) {
  return act(issuer, observer, send, session, firm, requestId, 'resend', reference, null);
}

export function correctStaffInvitation(issuer: pg.Pool, observer: pg.Pool, send: SyntheticSender,
  session: unknown, firm: string, requestId: string, reference: string, email: string) {
  return act(issuer, observer, send, session, firm, requestId, 'correct', reference, email);
}

async function command(issuer: pg.Pool, session: unknown, firm: string, requestId: string,
  operation: 'issue' | 'resend' | 'correct' | 'cancel', target: string | null, email: string | null) {
  if (typeof firm !== 'string' || typeof requestId !== 'string'
    || (operation !== 'issue' && typeof target !== 'string')
    || ((operation === 'issue' || operation === 'correct') && typeof email !== 'string')) return null;
  try {
    const { rows } = await issuer.query('SELECT * FROM firm_access.staff_action($1,$2,$3,$4,$5,$6)',
      [sessionDigest(session), firm, requestId, operation, target, email]);
    return rows.length === 1 ? rows[0] : null;
  } catch {
    return null;
  }
}

export async function cancelStaffInvitation(issuer: pg.Pool, session: unknown, firm: string,
  requestId: string, reference: string): Promise<boolean | null> {
  const result = await command(issuer, session, firm, requestId, 'cancel', reference, null);
  return result ? true : null;
}

async function act(issuer: pg.Pool, observer: pg.Pool, send: SyntheticSender, session: unknown,
  firm: string, requestId: string, operation: 'issue' | 'resend' | 'correct', target: string | null,
  email: string | null): Promise<Status | null> {
  const resultRow = await command(issuer, session, firm, requestId, operation, target, email);
  if (!resultRow) return null;
  const { reference, expires_at: expiresAt, delivery, dispatch, address } = resultRow;
  if (!dispatch) return { reference, expiresAt, delivery };

  // Only the first committed action response carries the internal attempt identifier.
  // Even if the sender accepted before losing its reply, never send again.
  let result: Delivery = 'unknown';
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<Delivery>(resolve => {
      timer = setTimeout(() => resolve('unknown'), 3000);
    });
    const response = await Promise.race([send(address, reference), timeout]);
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
}
