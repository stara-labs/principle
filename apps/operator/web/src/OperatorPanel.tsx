import '@fontsource-variable/inter';
import React, { useEffect, useRef, useState } from 'react';
import styles from './OperatorPanel.module.css';

type Assignment = {
  key: string; organization: string; recipient: string; email: string; replacement: boolean;
  firm: string | null; expiry: string | null; delivery: 'accepted' | 'unknown' | 'failed' | null;
  reference: string | null; until: string; remaining: number;
};
type ReviewCase = Assignment & { deadlineMs: number };
const options = { cache: 'no-store', redirect: 'error', credentials: 'same-origin' } as const;
const path = '/internal/api/onboarding';
const statuses = {
  accepted: 'Accepted for test delivery',
  unknown: 'Delivery unconfirmed. Check status before requesting a verified replacement.',
  failed: 'Delivery failed. Request a verified replacement through the existing onboarding contact.',
};

// Respect both the server deadline and elapsed time on this page.
function inWindow(item: ReviewCase) {
  return Date.parse(item.until) > Date.now() && item.deadlineMs > performance.now();
}

type Outcome = 'read' | 'confirmed' | 'unconfirmed';

async function submitInvitation(entry: ReviewCase): Promise<Outcome> {
  try {
    const result = await fetch(path, {
      ...options, method: 'POST', signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        key: entry.key, email: entry.email, reason: 'initial_administrator_onboarding',
        confirm: entry.replacement ? 'replace' : 'issue',
      }),
    });
    return result.status === 200 ? 'confirmed' : 'unconfirmed';
  } catch {
    // A lost reply may follow a successful write. Read back instead of resending.
    return 'unconfirmed';
  }
}

async function readAssignments() {
  const sentMs = performance.now();
  const response = await fetch(path, { ...options, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Assignments unavailable');
  const assignments: Assignment[] = await response.json();
  return { sentMs, assignments };
}

function queueMessage(items: ReviewCase[], trackedKey: string, outcome: Outcome) {
  const current = items.find(item => item.key === trackedKey);
  if ((outcome === 'unconfirmed' && !current?.delivery) || (outcome !== 'read' && !current)) {
    return 'Action unconfirmed. Check status before taking further action.';
  }
  if (current?.delivery) return statuses[current.delivery];
  return items.length ? 'Verified assignments updated.' : 'No current verified assignments.';
}

function useAssignments() {
  const [queue, setQueue] = useState<ReviewCase[]>([]);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('Checking operator access…');
  const active = useRef(false);
  const generation = useRef(0);
  const tracked = useRef('');
  const status = useRef<HTMLParagraphElement>(null);

  function begin(entry: ReviewCase | undefined, background: boolean) {
    if (active.current) {
      if (entry) setMessage('Checking status. Review the current assignment before confirming again.');
      return;
    }
    if (document.hidden || (entry && !inWindow(entry))) return;
    const id = ++generation.current;
    if (entry) tracked.current = entry.key;
    active.current = true;
    if (!background) {
      setBusy(true);
      setMessage(entry ? 'Submitting invitation…' : 'Checking operator access…');
    }
    return id;
  }

  async function refresh(entry?: ReviewCase, background = false) {
    const id = begin(entry, background);
    if (!id) return;
    try {
      const outcome = entry ? await submitInvitation(entry) : 'read';
      if (id !== generation.current) return;
      const { sentMs, assignments } = await readAssignments();
      if (id !== generation.current || document.hidden) return;
      const items = assignments.map(item => ({ ...item, deadlineMs: sentMs + item.remaining })).filter(inWindow);
      setQueue(items);
      setMessage(queueMessage(items, tracked.current, outcome));
    } catch {
      if (id !== generation.current) return;
      setQueue([]);
      setMessage('Access or status unavailable. Sign in again through Principle and check status before retrying.');
    } finally {
      if (id === generation.current) {
        setBusy(false);
        active.current = false;
        if (entry) status.current?.focus();
      }
    }
  }

  useAssignmentExpiry(queue, () => {
    setQueue(previous => previous.filter(inWindow));
    setMessage('Assignment window ended. Check current access.');
  });
  usePanelVisibility(() => {
    generation.current++;
    active.current = false;
    setQueue([]);
    setMessage('Checking operator access…');
  }, refresh, generation);
  return { busy, message, queue, refresh, status };
}

function useAssignmentExpiry(queue: ReviewCase[], expire: () => void) {
  useEffect(() => {
    if (!queue.length) return;
    const delayMs = Math.min(...queue.map(item =>
      Math.min(Date.parse(item.until) - Date.now(), item.deadlineMs - performance.now())));
    const timer = window.setTimeout(expire, Math.max(0, Math.ceil(delayMs)));
    return () => window.clearTimeout(timer);
  }, [queue]);
}

function usePanelVisibility(invalidate: () => void, refresh: (entry?: ReviewCase, background?: boolean) => Promise<void>,
  generation: React.RefObject<number>) {
  useEffect(() => {
    const visibility = () => {
      invalidate();
      if (!document.hidden) void refresh();
    };
    document.addEventListener('visibilitychange', visibility);
    document.title = 'First administrator invitations | Principle';
    const hide = () => { document.body.hidden = true; };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) window.location.reload(); };
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', restore);
    void refresh();
    const poll = window.setInterval(() => void refresh(undefined, true), 30000);
    return () => {
      generation.current++;
      document.removeEventListener('visibilitychange', visibility);
      window.clearInterval(poll);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', restore);
    };
  }, []);
}

type AssignmentActionProps = { item: ReviewCase; busy: boolean; refresh(item: ReviewCase): Promise<void> };

function AssignmentAction({ item, busy, refresh }: AssignmentActionProps) {
  if (item.delivery && item.expiry) {
    return <>
      <p>{statuses[item.delivery]}</p>
      <p>{Date.parse(item.expiry) <= Date.now() ? 'Expired' : 'Expires'} {new Date(item.expiry).toUTCString()}</p>
      <p>Support reference {item.reference}</p>
    </>;
  }
  return <form onSubmit={event => {
    event.preventDefault();
    if (new FormData(event.currentTarget).get('email') === item.email) void refresh(item);
  }}>
    <p>Reason · Initial administrator onboarding</p>
    {item.replacement && <p>Replacing the invitation cancels the previous link.</p>}
    <label>Confirm exact work email
      <input name="email" required autoComplete="off" spellCheck={false} onChange={event =>
        event.target.setCustomValidity(event.target.value === item.email ? '' : 'Enter the exact verified address shown above.')} />
    </label>
    <label><input type="checkbox" required /> I verified this recipient through the existing firm contact.</label>
    <button className={styles.primary} disabled={busy}>{item.replacement ? 'Cancel and reissue invitation' : 'Create firm and invite administrator'}</button>
  </form>;
}

function OperatorPanel() {
  const { busy, message, queue, refresh, status } = useAssignments();
  return <main className={styles.panel}>
    <strong className={styles.environment}>Staging · Synthetic delivery only</strong>
    <nav aria-label="Internal operations">Principle · Internal operations <a href="/internal/features">Firm features</a>
      <a href="/internal/sign-in/logout">Sign out</a>
    </nav>
    <h1>First administrator invitations</h1>
    <p>Use only verified assignments. If details change, request a new approval through the existing onboarding contact.</p>
    <p ref={status} tabIndex={-1} role="status" aria-atomic="true">{message}</p>
    <button disabled={busy} onClick={() => refresh()}>Check status</button>
    {queue.map(item => <section key={item.key}>
      <h2>{item.organization}</h2>
      <p>{item.firm ? 'Firm ID ' + item.firm : 'New allowlisted firm'}</p>
      <p>{item.recipient} · <bdi>{item.email}</bdi></p>
      <AssignmentAction item={item} busy={busy} refresh={refresh} />
    </section>)}
  </main>;
}

export { OperatorPanel };
