import type pg from 'pg';
import { sessionDigest } from './request-guard.ts';

type Delivery = 'sent' | 'failed' | 'unknown';
type Status = Readonly<{ reference: string; expiresAt: Date; delivery: Delivery }>;
type Acknowledgment = Readonly<{ delivery: 'sent'; actionId: string }>;
type SyntheticSender = (email: string, reference: string, actionId: string) => Promise<Delivery | Acknowledgment>;

function confirms(result: Delivery | Acknowledgment, correlation: string) {
  return result !== null && typeof result === 'object' && result.delivery === 'sent'
    && typeof correlation === 'string' && result.actionId === correlation;
}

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
  // Let the protected command record malformed denials without storing input
  // or failing a PostgreSQL UUID/text cast before it can check authority.
  const id = (value: unknown) => typeof value === 'string'
    && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value) ? value : null;
  const recipient = typeof email === 'string' && email.length <= 254 && !email.includes('\0') ? email : null;
  try {
    const { rows } = await issuer.query('SELECT * FROM firm_access.staff_action($1,$2,$3,$4,$5,$6)',
      [sessionDigest(session), id(firm), id(requestId), operation, id(target), recipient]);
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
  const { reference, expires_at: expiresAt, delivery, dispatch, address, correlation } = resultRow;
  if (!dispatch) return { reference, expiresAt, delivery };

  // Only the first committed action response carries the internal attempt identifier.
  // Even if the sender accepted before losing its reply, never send again.
  let result: Delivery = 'unknown';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = Promise.resolve().then(() => send(address, reference, correlation));
  const elapsed = Symbol();
  let timedOut = false;
  try {
    const timeout = new Promise<typeof elapsed>(resolve => {
      timer = setTimeout(() => resolve(elapsed), 3000);
    });
    const response = await Promise.race([pending, timeout]);
    if (response === elapsed) timedOut = true;
    else if (response === 'sent' || response === 'failed') result = response;
    else if (confirms(response, correlation)) result = 'sent';
  } catch {
    // Never persist sender diagnostics or infer non-delivery from an exception.
  } finally {
    clearTimeout(timer);
  }
  try {
    const recorded = await observer.query('SELECT firm_access.finish_staff_send($1,$2) AS outcome',
      [dispatch, result]);
    result = recorded.rows[0]?.outcome ?? 'unknown';
    if (timedOut && recorded.rows[0]?.outcome === 'unknown') {
      // Observe only this original promise, after unknown commits. No new
      // lookup, sender call or client-supplied verdict. Process loss is safe.
      void pending.then(async late => {
        if (!confirms(late, correlation)) return;
        await observer.query("SELECT firm_access.finish_staff_send($1,'sent',$2)", [dispatch, correlation]);
      }).catch(() => { /* No evidence or failed recording leaves the attempt unresolved. */ });
    }
  } catch {
    result = 'unknown';
  }
  return { reference, expiresAt, delivery: result };
}

// Trusted synthetic sender only. A committed positive handoff is durable
// evidence of acceptance, never a claim of delivery to a real mailbox.
export async function acceptStaffHandoff(sender: pg.Pool, email: string, reference: string, actionId: string) {
  try {
    const result = await sender.query('SELECT firm_access.accept_staff_handoff($1,$2,$3) AS accepted',
      [actionId, reference, email]);
    return result.rows[0]?.accepted === true ? 'sent' : 'unknown';
  } catch {
    return 'unknown';
  }
}

// Internal observer only. No send dependency, session or caller-supplied verdict.
// A customer-facing retry must still go through the authorized original command.
export async function reconcileStaffSend(observer: pg.Pool, firm: string, requestId: string): Promise<Status | null> {
  try {
    const { rows } = await observer.query('SELECT * FROM firm_access.reconcile_staff_send($1,$2)', [firm, requestId]);
    if (rows.length !== 1) return null;
    const { reference, expires_at: expiresAt, delivery } = rows[0];
    return { reference, expiresAt, delivery };
  } catch {
    return null;
  }
}
