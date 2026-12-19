import '@fontsource-variable/inter';
import React, { useEffect, useRef, useState } from 'react';
import styles from './OperatorPanel.module.css';

type Case = {
  key: string; organization: string; recipient: string; email: string; replacement: boolean;
  firm: string | null; expiry: string | null; delivery: 'accepted' | 'unknown' | 'failed' | null;
  reference: string | null; until: string; remaining: number; limit: number;
};
const path = '/internal/api/onboarding';
const statuses = {
  accepted: 'Accepted for test delivery',
  unknown: 'Delivery unconfirmed. Check status before requesting a verified replacement.',
  failed: 'Delivery failed. Request a verified replacement through the existing onboarding contact.',
};

function OperatorPanel() {
  const [queue, setQueue] = useState<Case[]>([]);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('Checking operator access…');
  const active = useRef(false);
  const generation = useRef(0);
  const tracked = useRef('');
  const valid = (item: Case) => Date.parse(item.until) > Date.now() && item.limit > performance.now();
  const status = useRef<HTMLParagraphElement>(null);

  async function refresh(entry?: Case, background = false) {
    if (active.current) {
      if (entry) setMessage('Checking status. Review the current assignment before confirming again.');
      return;
    }
    if (document.hidden || (entry && !valid(entry))) return;
    const id = ++generation.current;
    if (entry) tracked.current = entry.key;
    active.current = true;
    if (!background) setBusy(true);
    if (!background) setMessage(entry ? 'Submitting invitation…' : 'Checking operator access…');
    let uncertain = false;
    const options = { cache: 'no-store', redirect: 'error', credentials: 'same-origin' } as const;
    try {
      if (entry) {
        try {
          const result = await fetch(path, { ...options, method: 'POST', signal: AbortSignal.timeout(10000),
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: entry.key, email: entry.email, reason: 'initial_administrator_onboarding',
              confirm: entry.replacement ? 'replace' : 'issue' }) });
          uncertain = result.status !== 200;
        } catch { uncertain = true; }
      }
      if (id !== generation.current) return;
      const sent = performance.now();
      const response = await fetch(path, { ...options, signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error();
      const data: Case[] = await response.json();
      if (id !== generation.current || document.hidden) return;
      const items = data.map(item => ({ ...item, limit: sent + item.remaining })).filter(valid);
      setQueue(items);
      const current = items.find(item => item.key === tracked.current);
      setMessage((uncertain && !current?.delivery) || (entry && !current) ? 'Action unconfirmed. Check status before taking further action.'
        : current?.delivery ? statuses[current.delivery] : items.length ? 'Verified assignments updated.' : 'No current verified assignments.');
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

  useEffect(() => {
    if (!queue.length) return;
    const delay = Math.min(...queue.map(item => Math.min(Date.parse(item.until) - Date.now(), item.limit - performance.now())));
    const timer = window.setTimeout(() => {
      setQueue(previous => previous.filter(valid));
      setMessage('Assignment window ended. Check current access.');
    }, Math.max(0, Math.ceil(delay)));
    return () => window.clearTimeout(timer);
  }, [queue]);

  useEffect(() => {
    const visibility = () => {
      generation.current++;
      active.current = false;
      setQueue([]);
      setMessage('Checking operator access…');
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

  return <main className={styles.panel}>
    <strong className={styles.environment}>Staging · Synthetic delivery only</strong>
    <p>Principle · Internal operations</p>
    <h1>First administrator invitations</h1>
    <p>Use only verified assignments. If details change, request a new approval through the existing onboarding contact.</p>
    <p ref={status} tabIndex={-1} role="status" aria-atomic="true">{message}</p>
    <button disabled={busy} onClick={() => refresh()}>Check status</button>
    {queue.map(item => <section key={item.key}>
      <h2>{item.organization}</h2>
      <p>{item.firm ? 'Firm ID ' + item.firm : 'New allowlisted firm'}</p>
      <p>{item.recipient} · <bdi>{item.email}</bdi></p>
      {item.delivery && item.expiry ? <>
        <p>{statuses[item.delivery]}</p>
        <p>{Date.parse(item.expiry) <= Date.now() ? 'Expired' : 'Expires'} {new Date(item.expiry).toUTCString()}</p>
        <p>Support reference {item.reference}</p>
      </> : <form onSubmit={event => {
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
      </form>}
    </section>)}
  </main>;
}

export { OperatorPanel };
