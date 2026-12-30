import '@fontsource-variable/inter';
import React, { useEffect, useId, useRef, useState } from 'react';
import { administratorAddress, NewTestFirm } from './NewTestFirm';
import styles from './OperatorPanel.module.css';

type Assignment = {
  key: string; organization: string; recipient: string; email: string; replacement: boolean;
  firm: string | null; expiry: string | null; delivery: 'accepted' | 'unknown' | 'failed' | null;
  reference: string | null; until: string; remaining: number; verificationRequired?: true;
};
type ReviewCase = Assignment & { deadlineMs: number };
const options = { cache: 'no-store', redirect: 'error', credentials: 'same-origin' } as const;
const path = '/internal/api/onboarding';
const unavailable = 'Access or status unavailable. Sign in again through Principle and check status before retrying.';
const statuses = {
  accepted: 'Invitation accepted for delivery',
  unknown: 'Delivery unconfirmed. Check status before requesting a verified replacement.',
  failed: 'Delivery failed. Request a verified replacement through the existing onboarding contact.',
};

// Respect both the server deadline and elapsed time on this page.
function inWindow(item: ReviewCase) {
  return Date.parse(item.until) > Date.now() && item.deadlineMs > performance.now();
}

type Outcome = 'read' | 'confirmed' | 'unconfirmed';

// The displayed consequence and the submitted decision must always agree.
function assignmentAction(item: ReviewCase) {
  if (item.verificationRequired) {
    return {
      confirm: 'verify', reason: 'existing_contact_confirmed',
      label: 'Record verification', progress: 'Recording verification…',
      confirmation: 'I verified this recipient and address through the existing firm contact.',
      effect: 'This records your verification. You’ll review the invitation separately.',
    };
  }
  if (item.replacement) {
    return {
      confirm: 'replace', reason: 'initial_administrator_onboarding',
      label: 'Cancel and reissue invitation', progress: 'Replacing invitation…',
      confirmation: 'Cancel the previous invitation and invite this administrator.',
      effect: 'Replacing the invitation cancels the previous link.',
    };
  }
  return {
    confirm: 'issue', reason: 'initial_administrator_onboarding',
    label: 'Create firm and invite administrator', progress: 'Submitting invitation…',
    confirmation: 'Create this firm and invite the named administrator.',
    effect: 'The invitation goes to the verified work email shown above.',
  };
}

type Action = ReviewCase | { label: string };

function command(entry: Action) {
  if ('label' in entry) return { confirm: 'prepare-test-firm', label: entry.label };
  const { reason, confirm } = assignmentAction(entry);
  return { key: entry.key, email: entry.email, reason, confirm };
}

async function submitAssignment(entry: Action): Promise<Outcome> {
  try {
    const result = await fetch(path, {
      ...options, method: 'POST', signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(command(entry)),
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
  return { sentMs, assignments, directory: response.headers.get('X-Principle-Directory') === 'enabled',
    canPrepare: response.headers.get('X-Principle-Test-Firms') === 'allowed' };
}

function queueMessage(items: ReviewCase[], trackedKey: string, outcome: Outcome, entry?: Action) {
  if (entry && 'label' in entry) {
    if (outcome === 'confirmed') return 'Firm added to your queue. Verify the administrator’s email address next.';
    return 'Request unconfirmed. Check your queue for this name before adding another firm.';
  }
  if (entry?.verificationRequired) return verificationMessage(outcome);
  return deliveryMessage(items, trackedKey, outcome);
}

function deliveryMessage(items: ReviewCase[], trackedKey: string, outcome: Outcome) {
  const current = items.find(item => item.key === trackedKey);
  if ((outcome === 'unconfirmed' && !current?.delivery) || (outcome !== 'read' && !current)) {
    return 'Action unconfirmed. Check status before taking further action.';
  }
  if (current?.delivery) return statuses[current.delivery];
  return items.length ? 'Assignments updated.' : 'No current assignments.';
}

// Verification replaces the selection key. Never infer success from a
// similarly named assignment or reuse its approval for an automatic send.
function verificationMessage(outcome: Outcome) {
  if (outcome === 'confirmed') return 'Verification recorded. No invitation was sent.';
  return 'Verification response unavailable. Review the refreshed assignments before continuing.';
}

function progress(entry?: Action) {
  if (!entry) return 'Checking operator access…';
  if ('label' in entry) return 'Adding firm to your queue…';
  return assignmentAction(entry).progress;
}

function stale(entry?: Action) {
  return entry && 'key' in entry && !inWindow(entry);
}

function useQueueRequests(setBusy: (busy: boolean) => void, setMessage: (message: string) => void) {
  const active = useRef<'poll' | 'foreground' | null>(null);
  const generation = useRef(0);
  const tracked = useRef('');

  function begin(entry: Action | undefined, background: boolean) {
    // A new test request does not depend on the displayed queue. Supersede
    // an older poll so submitting the dialog never silently loses the name.
    const supersedesPoll = active.current === 'poll' && entry && 'label' in entry;
    if (active.current && !supersedesPoll) {
      if (entry) setMessage('Checking status. Review the current assignment before confirming again.');
      return;
    }
    if (document.hidden || stale(entry)) return;
    const id = ++generation.current;
    if (entry) tracked.current = 'key' in entry ? entry.key : '';
    active.current = background ? 'poll' : 'foreground';
    if (!background) {
      setBusy(true);
      setMessage(progress(entry));
    }
    return id;
  }

  return { active, generation, tracked, begin };
}

function useAssignments() {
  const [directory,setDirectory] = useState(false);
  const [canPrepare, setCanPrepare] = useState(false);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('Checking operator access…');
  const { queue, setQueue } = useCurrentAssignments(setMessage);
  const { active, generation, tracked, begin } = useQueueRequests(setBusy, setMessage);
  const pollingPaused = useRef(false);
  const status = useRef<HTMLParagraphElement>(null);

  async function refresh(entry?: Action, background = false) {
    const id = begin(entry, background);
    if (!id) return;
    try {
      const outcome = entry ? await submitAssignment(entry) : 'read';
      if (id !== generation.current) return;
      const { sentMs, assignments, directory, canPrepare: allowed } = await readAssignments();
      if (id !== generation.current || document.hidden) return;
      const items = assignments.map(item => ({ ...item, deadlineMs: sentMs + item.remaining })).filter(inWindow);
      pollingPaused.current = false;
      setDirectory(directory);
      setCanPrepare(allowed);
      setQueue(items);
      setMessage(queueMessage(items, tracked.current, outcome, entry));
    } catch {
      if (id !== generation.current) return;
      pollingPaused.current = true;
      setCanPrepare(false);
      setQueue([]);
      setMessage(unavailable);
    } finally {
      if (id === generation.current) {
        setBusy(false);
        active.current = null;
        if (entry) status.current?.focus();
      }
    }
  }

  usePanelVisibility(() => {
    generation.current++;
    active.current = null;
    setCanPrepare(false);
    setQueue([]);
    setBusy(false);
    setMessage(pollingPaused.current ? unavailable : 'Checking operator access…');
  }, background => {
    // An expired tab must not generate repeat access failures, even on refocus.
    if (!pollingPaused.current) void refresh(undefined, background);
  }, generation);
  return { busy, canPrepare, directory, message, queue, refresh, status };
}

// Remove an expired selection even if a read is still in flight.
function useCurrentAssignments(setMessage: (message: string) => void) {
  const [queue, setQueue] = useState<ReviewCase[]>([]);
  useEffect(() => {
    if (!queue.length) return;
    const delayMs = Math.min(...queue.map(item =>
      Math.min(Date.parse(item.until) - Date.now(), item.deadlineMs - performance.now())));
    const timer = window.setTimeout(() => {
      setQueue(previous => previous.filter(inWindow));
      setMessage('Assignment window ended. Check current access.');
    }, Math.max(0, Math.ceil(delayMs)));
    return () => window.clearTimeout(timer);
  }, [queue, setMessage]);
  return { queue, setQueue };
}

function usePanelVisibility(invalidate: () => void, refresh: (background?: boolean) => void,
  generation: React.RefObject<number>) {
  useEffect(() => {
    const visibility = () => {
      invalidate();
      if (!document.hidden) refresh();
    };
    document.addEventListener('visibilitychange', visibility);
    document.title = 'First administrator invitations | Principle';
    const hide = () => { document.body.hidden = true; };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) window.location.reload(); };
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', restore);
    refresh();
    const poll = window.setInterval(() => refresh(true), 30000);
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
  const effect = useId();
  if (item.delivery && item.expiry) {
    return <>
      <p>{statuses[item.delivery]}</p>
      <p>{Date.parse(item.expiry) <= Date.now() ? 'Expired' : 'Expires'} {new Date(item.expiry).toUTCString()}</p>
      <p>Support reference {item.reference}</p>
    </>;
  }
  const action = assignmentAction(item);
  return <form className={styles.assignment} onSubmit={event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    if (fields.get('email') !== item.email || !fields.has('confirmed')) return;
    void refresh(item);
  }}>
    <h3>{item.verificationRequired ? 'Verify recipient' : 'Recipient verified'}</h3>
    <p id={effect}>{action.effect}</p>
    {!item.verificationRequired && <p>Reason · Initial administrator onboarding</p>}
    <label>Confirm exact work email
      <input name="email" required autoComplete="off" autoCapitalize="none" inputMode="email" spellCheck={false}
        onChange={event => event.target.setCustomValidity(
          event.target.value === item.email ? '' : 'Enter the exact work email shown above.',
        )} />
    </label>
    <label className={styles.confirmation}>
      <input type="checkbox" name="confirmed" required /> {action.confirmation}
    </label>
    <button className={styles.primary} aria-describedby={effect} disabled={busy}>{action.label}</button>
  </form>;
}

// Only the generated contact has a display prefix. Preserve imported names
// and the exact verification address, including its reserved domain.
function assignmentDisplay(item: Assignment) {
  const prefix = 'Test · ';
  const name = item.organization.slice(prefix.length);
  if (item.organization.startsWith(prefix) && item.recipient === 'Test Administrator' &&
      item.email === administratorAddress(name)) {
    return { name, recipient: 'Administrator' };
  }
  return { name: item.organization, recipient: item.recipient };
}

function OperatorPanel() {
  const { busy, canPrepare, directory, message, queue, refresh, status } = useAssignments();
  return <main className={styles.panel}>
    <nav aria-label="Internal operations">Principle · Internal operations <a href="/internal/features">Firm features</a>
      {directory && <a href="/internal/operators">Operators</a>}
      <a href="/internal/sign-in/logout">Sign out</a>
    </nav>
    <h1>First administrator invitations</h1>
    <p>Review the firm and recipient. If any details differ, request a new approval through the existing onboarding contact.</p>
    <p ref={status} tabIndex={-1} role="status" aria-atomic="true">{message}</p>
    <div className={styles.actions}>
      {canPrepare && <NewTestFirm busy={busy} prepare={label => void refresh({ label })} />}
      <button disabled={busy} onClick={() => refresh()}>Check status</button>
    </div>
    {queue.map(item => {
      const display = assignmentDisplay(item);
      return <section key={item.key}>
        <h2>{display.name}</h2>
        <p>{item.firm ? 'Firm ID ' + item.firm : 'Pending firm'}</p>
        <p>{display.recipient} · <bdi>{item.email}</bdi></p>
        <AssignmentAction item={item} busy={busy} refresh={refresh} />
      </section>;
    })}
  </main>;
}

export { OperatorPanel };
