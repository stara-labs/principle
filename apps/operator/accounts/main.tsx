import React, { useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import theme from '../../web/src/Theme.module.css';
import styles from '../web/src/OperatorPanel.module.css';
import layout from './Directory.module.css';

type Account = {
  version: string | null; name: string; email: string; state: string; manager: boolean; self: boolean;
  expiry: string | null; delivery: string | null; lastLogin: string | null;
};
type Directory = { remaining: number; manager: boolean; accounts: Account[] };
const operations = {
  withdraw: ['Stop setup','Block account setup and sign-in. A separate identity review is required before recovery.'],
  renew: ['Reopen setup','If the operator already added an authenticator, ask them to sign in. Only reopen for 15 minutes if they have no authenticator.'],
  invite: ['Send invitation','Send a one-time setup code valid for 24 hours.'],
  resend: ['Resend invitation','This replaces the previous code immediately.'],
  cancel: ['Cancel invitation','The code will stop working immediately.'],
  reset: ['Send password reset','End current sessions and email a password reset. The authenticator stays in place.'],
  revoke: ['Sign out everywhere','End every current operator session. A new sign-in will require an authenticator.'],
  suspend: ['Suspend access','End all operator sessions and block access to Principle.'],
  restore: ['Restore access','Confirm that access was reviewed. A fresh sign-in is required.'],
};
type Decision = { op: keyof typeof operations; person?: Account };
const notices: Record<string,string> = {
  accepted: 'Invitation accepted for delivery.',
  failed: 'Email rejected. Check the address before resending.',
  unknown: 'Delivery unconfirmed. Resending will replace the current code.',
  updated: 'Account updated.',
  requested: 'Password reset requested. The authenticator stays in place.',
};
const unavailable = 'Couldn’t confirm the change. Check status before retrying. Sign in again if your session expired.';

async function post(input: object) {
  const response = await fetch('/internal/operators/action', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal: AbortSignal.timeout(25000),
  });
  if (!response.ok) throw new Error('Account action unavailable');
  return response.json();
}

function Recipient({ forgot }: { forgot: boolean }) {
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');
  const [done,setDone] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    event.currentTarget.reset();
    setBusy(true);
    try {
      const input = forgot ? { op: 'forgot' } : { op: 'claim', code: data.get('code'), password: data.get('password') };
      await post(input);
      setMessage(forgot ? 'If eligible, you’ll receive a password reset email. Your authenticator is still required.' :
        'Password created. Sign in within 15 minutes to set up your authenticator. Then sign in again with a fresh code.');
      setDone(true);
    } catch {
      setMessage('Setup couldn’t be confirmed. Check your work account and latest code or contact your administrator.');
    } finally {
      setBusy(false);
    }
  }
  return <>
    <h1>{forgot ? 'Reset your password' : 'Set up your operator account'}</h1>
    {!done && <form method="post" onSubmit={submit}>
      <p>Use the Google work account associated with your invitation.</p>
      {!forgot && <>
        <label>Invitation code<input name="code" required autoComplete="one-time-code" maxLength={32} minLength={32} /></label>
        <label>New password · 12 characters or more
          <input name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={128} />
        </label>
      </>}
      <button className={styles.primary} disabled={busy}>{forgot ? 'Send password reset' : 'Create password'}</button>
    </form>}
    <p role="status">{busy ? 'Checking account…' : message}</p>
    <a href="/internal/sign-in">Continue to sign-in</a>
  </>;
}

type DialogProps = Decision & { close(): void; refresh(message: string): void };
function Confirm({ op, person, close, refresh }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy,setBusy] = useState(false);
  const [title,copy] = operations[op];
  useEffect(() => { ref.current?.showModal(); }, []);
  function dismiss() {
    ref.current?.close();
    close();
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    let message = unavailable;
    try {
      const result = await post({
        op, version: person?.version, name: person?.name ?? data.get('name'), recipient: person?.email ?? data.get('email'),
        reason: data.get('reason'),
      });
      message = notices[result.status] ?? unavailable;
    } catch {
      // Read back before allowing another action after an uncertain reply.
    }
    dismiss();
    refresh(message);
  }
  return <dialog ref={ref} aria-labelledby="decision" onCancel={event => {
    event.preventDefault();
    if (!busy) dismiss();
  }}>
    <form onSubmit={submit} method="post">
      <h2 id="decision">{title}</h2>
      {person && <p>{person.name} · {person.email} · {person.manager ? 'Account manager' : 'Operator'}</p>}
      {!person && <>
        <label>Full name<input name="name" required maxLength={80} /></label>
        <label>Work email<input type="email" name="email" required autoComplete="off" /></label>
      </>}
      <p>{copy}</p>
      <label>Reason
        <select name="reason" required defaultValue="">
          <option value="" disabled>Select a reason</option>
          {(op === 'restore' || op === 'renew') ? <option value="reviewed">Access review completed</option> : <>
            <option value="onboarding">Operator onboarding</option>
            <option value="support">Support request</option>
            <option value="security">Security response</option>
          </>}
        </select>
      </label>
      <div className={styles.actions}>
        <button type="button" onClick={dismiss} disabled={busy}>Go back</button>
        <button className={styles.primary} disabled={busy}>{busy ? 'Submitting…' : title}</button>
      </div>
    </form>
  </dialog>;
}

function actions(person: Account): Decision['op'][] {
  if (person.self) return ['reset'];
  switch (person.state) {
    case 'reserved': case 'canceled': return ['invite'];
    case 'pending': return ['resend','cancel'];
    case 'claiming': return ['withdraw'];
    case 'enrolling': return person.expiry && Date.parse(person.expiry) <= Date.now() ? ['renew','withdraw'] : ['withdraw'];
    case 'active': return ['reset','revoke','suspend'];
    case 'suspended': return ['restore'];
    default: return [];
  }
}

function status(person: Account) {
  const expired = person.expiry && Date.parse(person.expiry) <= Date.now();
  switch (person.state) {
    case 'pending': return expired ? 'Invitation expired' : 'Invited';
    case 'enrolling': return expired ? 'Setup window closed · sign in if already enrolled' : 'Authenticator setup';
    case 'withdrawn': return 'Setup stopped · review required';
    case 'claiming': return 'Check setup with support';
    case 'reserved': return 'Ready to invite';
    case 'canceled': return 'Invitation canceled';
    case 'active': return 'Active · MFA enrolled';
    default: return 'Suspended';
  }
}

function AccountDetails({ person }: { person: Account }) {
  return <>
    <h2>{person.name}{person.self && ' (you)'}</h2>
    <p>{person.email} · {person.manager ? 'Account manager' : 'Operator'}</p>
    <strong>{status(person)}</strong>
    {person.delivery && person.state === 'pending' && <p>{notices[person.delivery]}</p>}
    {person.expiry && <p>Expires {new Date(person.expiry).toLocaleString()}</p>}
    {person.lastLogin && <p>Last sign-in {new Date(person.lastLogin).toLocaleString()}</p>}
  </>;
}

function useDirectory() {
  const [decision,choose] = useState<Decision>();
  const [directory,setDirectory] = useState<Directory>();
  const [message,setMessage] = useState('Checking access…');
  const [query,search] = useState('');
  const statusRef = useRef<HTMLParagraphElement>(null);
  const generation = useRef(0);
  const timer = useRef<number | undefined>(undefined);

  function clear(notice: string) {
    generation.current++;
    choose(undefined);
    setDirectory(undefined);
    search('');
    setMessage(notice + ' Sign in again to check access.');
  }

  async function refresh(notice: string) {
    const current = ++generation.current;
    const started = performance.now();
    setDirectory(undefined);
    if (notice) statusRef.current?.focus();
    try {
      const result: Directory = await post({ op: 'list' });
      if (current !== generation.current) return;
      const delay = result.remaining - (performance.now() - started);
      if (!Number.isSafeInteger(result.remaining) || result.remaining > 300000 || delay <= 0) return clear(notice);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => clear(''), delay);
      setDirectory(result);
      setMessage(notice);
    } catch {
      if (current === generation.current) clear(notice);
    }
  }

  useEffect(() => {
    void refresh('');
    return () => {
      generation.current++;
      window.clearTimeout(timer.current);
    };
  }, []);
  return { decision, choose, directory, query, search, message, statusRef, refresh };
}

function Operators() {
  const { decision, choose, directory, query, search, message, statusRef, refresh } = useDirectory();
  const people = directory?.accounts.filter(person =>
    (person.name + ' ' + person.email).toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <nav aria-label="Internal operations">
      {directory?.manager && <a href="/internal/onboarding">First administrators</a>}
      <a href="/internal/sign-in">{directory ? 'Sign in again' : 'Sign in'}</a>
      {directory && <a href="/internal/sign-in/logout#operators">Sign out</a>}
    </nav>
    <h1>Operators</h1>
    <p role="status" tabIndex={-1} ref={statusRef}>{message}</p>
    {directory && !directory.manager && <p>You’re signed in. Contact your administrator for an assignment.</p>}
    {directory?.manager && <>
      <div className={styles.actions}>
        <input type="search" aria-label="Find operator" placeholder="Find by name or email"
          value={query} onChange={event => search(event.target.value)} />
        <button className={styles.primary} onClick={() => choose({ op: 'invite' })}>Invite operator</button>
        <button onClick={() => refresh('Status checked.')}>Check status</button>
      </div>
      {people?.length === 0 && <p>No matching operators.</p>}
      {people?.map(person => <section key={person.email}>
        <AccountDetails person={person} />
        <div className={styles.actions}>
          {actions(person).map(op => <button key={op} aria-label={operations[op][0] + ' for ' + person.email} onClick={() => choose({ op, person })}>{operations[op][0]}</button>)}
        </div>
      </section>)}
      {decision && <Confirm {...decision} close={() => choose(undefined)} refresh={refresh} />}
    </>}
  </>;
}

const mount = document.getElementById('root');
if (!mount) throw new Error('Missing operator mount');
const root = createRoot(mount);
const path = location.pathname;
root.render(<>
  <strong className={theme.environment}>Staging</strong>
  <main className={styles.panel + ' ' + layout.directory}>
    <header>Principle · Internal operations</header>
    {path === '/internal/operators' ? <Operators /> : <Recipient forgot={path.endsWith('/forgot')} />}
  </main>
</>);
window.addEventListener('pagehide', () => root.unmount());
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
