import type { Pool } from 'pg';

type Dispatch = Readonly<{ address: string; firm: string; invitation: string; attempt: string; expiresAt: Date }>;
type Observation = Readonly<{ attempt: string; verdict: 'accepted' | 'failed' }>;
type Sender = (dispatch: Dispatch, signal: AbortSignal) => Promise<Observation | null>;
type Receipt = Readonly<{ firm: string; reference: string; expiresAt: Date; status: 'unknown' | 'accepted' | 'failed' }>;

// An independent adapter may reconcile a durable, exact-attempt observation
// after restart. No operator or recipient input may supply that observation.
async function observeInitial(observer: Pool, evidence: Observation) {
  try {
    const { rows } = await observer.query('SELECT firm_access.observe_initial($1,$2) AS confirmed',
      [evidence.attempt, evidence.verdict]);
    return rows[0]?.confirmed === true;
  } catch {
    return false;
  }
}

// The operator pool must belong to the individual MFA-authenticated principal.
// A fresh autocommit statement seals the receipt before any external handoff.
async function issueInitial(operator: Pool, observer: Pool, send: Sender, approval: string): Promise<Receipt | null> {
  const id = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(approval) ? approval : null;
  try {
    const { rows: [row] } = await operator.query('SELECT * FROM firm_access.issue_initial($1)', [id]);
    if (!row) return null;
    const { reference, expires_at: expiresAt, status, attempt, address, firm, invitation } = row;
    if (!attempt) return { firm, reference, expiresAt, status };
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<null>(resolve => {
        timer = setTimeout(() => { controller.abort(); resolve(null); }, 3000);
      });
      const evidence = await Promise.race([timeout, send({ address, firm, invitation, attempt, expiresAt }, controller.signal)]);
      if (evidence && evidence.attempt === attempt && await observeInitial(observer, evidence)) {
        return { firm, reference, expiresAt, status: evidence.verdict };
      }
    } catch {
      // Never echo sender diagnostics or infer failure after an ambiguous send.
    } finally {
      clearTimeout(timer);
    }
    return { firm, reference, expiresAt, status: 'unknown' };
  } catch {
    // A lost commit response must be retried with the same approval only.
    return null;
  }
}

export { issueInitial, observeInitial };
export type { Dispatch, Observation, Receipt, Sender };
