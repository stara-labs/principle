import type { FirmEntitlement } from './features.ts';
import type pg from 'pg';
import { sessionDigest } from './request-guard.ts';
import { staffIssuer, staffObserver, type Delivery, type SendAction, type Status } from './database/staff-invitations.repository.ts';

type Acknowledgment = Readonly<{ delivery: 'sent'; actionId: string }>;
type SyntheticSender = (email: string, reference: string, actionId: string, link?: string) => Promise<Delivery | Acknowledgment>;
type Sender = SyntheticSender | { origin: string; send: SyntheticSender; rollout: FirmEntitlement };

function confirms(result: Delivery | Acknowledgment, correlation: string) {
  return result !== null && typeof result === 'object' && result.delivery === 'sent'
    && typeof correlation === 'string' && result.actionId === correlation;
}

// Private synthetic seam only. Both pools use independent autocommit statements.
// The caller retains one request ID across retries, including a lost response.
async function issueStaffInvitation(issuer: pg.Pool, observer: pg.Pool, send: Sender,
  session: unknown, firm: string, requestId: string, email: string): Promise<Status | null> {
  return act(issuer, observer, send, session, firm, requestId, { operation: 'issue', target: null, email });
}

function resendStaffInvitation(issuer: pg.Pool, observer: pg.Pool, send: Sender,
  session: unknown, firm: string, requestId: string, reference: string) {
  return act(issuer, observer, send, session, firm, requestId, { operation: 'resend', target: reference, email: null });
}

function correctStaffInvitation(issuer: pg.Pool, observer: pg.Pool, send: Sender,
  session: unknown, firm: string, requestId: string, reference: string, email: string) {
  return act(issuer, observer, send, session, firm, requestId, { operation: 'correct', target: reference, email });
}

async function cancelStaffInvitation(issuer: pg.Pool, session: unknown, firm: string,
  requestId: string, reference: string): Promise<boolean | null> {
  try {
    return await staffIssuer(issuer).cancel(sessionDigest(session), firm, requestId, reference);
  } catch {
    return null;
  }
}

async function act(issuer: pg.Pool, observer: pg.Pool, send: Sender, session: unknown,
  firm: string, requestId: string, action: SendAction): Promise<Status | null> {
  const receipt = await staffIssuer(issuer).prepareSend(sessionDigest(session), firm, requestId, action)
    .catch(() => null);
  if (!receipt) return null;
  const { status, dispatch } = receipt;
  if (!dispatch) return status;
  const { address, attempt, correlation } = dispatch;
  const { reference } = status;
  // Only the first committed action response carries the internal attempt identifier.
  // Even if the sender accepted before losing its reply, never send again.
  let result: Delivery = 'unknown';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const elapsed = Symbol();
  let timedOut = false;
  const pending = Promise.resolve().then(async () => {
    if (typeof send === 'function') return send(address, reference, correlation);
    // Use the committed dispatch only. The browser's firm selector cannot
    // choose the link destination, tenant, recipient or invitation.
    const destination = await staffIssuer(issuer).delivery(attempt, correlation, address, reference);
    if (!destination || !send.rollout.includes(destination.firm) || timedOut) return 'failed' as const;
    if (destination.tenant === null) return send.send(address, reference, correlation);
    const link = send.origin + '/join#' + destination.firm + '/' + reference + '/' + destination.tenant;
    return send.send(address, reference, correlation, link);
  });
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
    const observation = staffObserver(observer);
    const recorded = await observation.finish(attempt, result);
    result = recorded ?? 'unknown';
    if (timedOut && recorded === 'unknown') {
      // Observe only this original promise, after unknown commits. No new
      // lookup, sender call or client-supplied verdict. Process loss is safe.
      void pending.then(async late => {
        if (!confirms(late, correlation)) return;
        await observation.confirm(attempt, correlation);
      }).catch(() => { /* No evidence or failed recording leaves the attempt unresolved. */ });
    }
  } catch {
    result = 'unknown';
  }
  return { ...status, delivery: result };
}

// Internal observer only. No send dependency, session or caller-supplied verdict.
// A customer-facing retry must still go through the authorized original command.
async function reconcileStaffSend(observer: pg.Pool, firm: string, requestId: string): Promise<Status | null> {
  try {
    return await staffObserver(observer).reconcile(firm, requestId);
  } catch {
    return null;
  }
}

export {
  issueStaffInvitation,
  resendStaffInvitation,
  correctStaffInvitation,
  cancelStaffInvitation,
  reconcileStaffSend,
};
export type { SyntheticSender };
