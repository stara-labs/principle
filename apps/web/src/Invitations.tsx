import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import theme from './Theme.module.css';
import styles from './Invitations.module.css';

type Offer = { reference: string; email: string; expiresAt: string; delivery: 'sent' | 'unknown' | 'failed' };
type List = { firm: string; offers: Offer[] };
type Action = { operation: 'issue' | 'resend' | 'correct' | 'cancel' | 'check'; reference?: string; email?: string };
type Command = Action & { firm: string; requestId: string };
const endpoint = '/api/admin/invitations';
const outcomes = {
  sent: 'Accepted for delivery',
  unknown: 'Delivery unconfirmed. Check before sending again. If still unclear, give support the reference below.',
  failed: 'Sending failed. Resend before expiry or replace the invitation.',
};

function Invitations({ expectedFirm, onDenied, retain }: {
  expectedFirm?: string;
  onDenied?: () => void;
  retain?: (pending: boolean) => void;
}) {
  const [list, setList] = useState<List>();
  const [message, setMessage] = useState('Loading invitations…');
  const [busy, setBusy] = useState(true);
  const [retry, setRetry] = useState<Command>();
  const [edit, setEdit] = useState<Action>();
  // Keep the original action ID through panel changes until resolved or dismissed.
  useLayoutEffect(() => { retain?.(busy || !!retry); }, [busy, retry, retain]);
  const reload = useRef<HTMLButtonElement>(null);
  const active = useRef(false);
  const restore = useRef(false);
  useLayoutEffect(() => {
    if (!busy && restore.current) {
      restore.current = false;
      reload.current?.focus();
    }
  }, [busy]);

  async function refresh(command?: Command) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setEdit(undefined);
    let notice = '';
    let affected: string | undefined;
    let uncertain = retry;
    if (command) {
      uncertain = command;
      try {
        const response = await fetch(endpoint, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command),
          signal: AbortSignal.timeout(10000),
        });
        if (response.ok) {
          affected = (await response.json()).reference;
          uncertain = undefined;
          notice = command.operation === 'cancel' ? 'Invitation cancelled.' : 'Invitation no longer pending.';
        } else if (response.status === 409) {
          notice = 'Action unconfirmed. Check the address and pending list before trying again.';
        }
      } catch { /* Recover with the same request ID only. */ }
    }
    try {
      const response = await fetch(endpoint, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
      if (response.status === 403) {
        uncertain = undefined;
        onDenied?.();
      }
      if (!response.ok) throw new Error();
      const current: List = await response.json();
      if (expectedFirm && current.firm !== expectedFirm) {
        onDenied?.();
        return;
      }
      setList(current);
      if (affected && command?.operation !== 'cancel') {
        const offer = current.offers.find(item => item.reference === affected);
        if (offer) notice = 'Latest update. ' + outcomes[offer.delivery];
      }
      if ((list && list.firm !== current.firm) || (uncertain && uncertain.firm !== current.firm)) {
        uncertain = undefined;
        notice = 'Your firm changed. Review the current list.';
      }
      setRetry(uncertain);
      setMessage(notice || (uncertain ? 'Action unconfirmed. Review the list or retry the same request.' :
        current.offers.length + ' pending invitations.'));
    } catch {
      setList(undefined);
      setRetry(uncertain);
      setMessage('Invitations unavailable. Check your session and reload the list before taking further action.');
    } finally {
      active.current = false;
      setBusy(false);
      restore.current = !!(command || list);
    }
  }

  useEffect(() => {
    document.title = 'Staff invitations | Principle';
    void refresh();
    const restore = (event: PageTransitionEvent) => { if (event.persisted) window.location.reload(); };
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, []);

  function submit(action: Action) {
    if (list) void refresh({ ...action, firm: list.firm, requestId: crypto.randomUUID() });
  }

  function addressForm(offer?: Offer) {
    return <form onSubmit={event => {
      event.preventDefault();
      const email = String(new FormData(event.currentTarget).get('address'));
      submit(offer ? { operation: 'correct', reference: offer.reference, email } : { operation: 'issue', email });
      event.currentTarget.reset();
    }}>
      <label>{offer ? 'New work email' : 'Work email'}
        <input name="address" inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false}
          required maxLength={254} pattern="[^\s@]+@[^\s@]+\.[^\s@]+" autoFocus={!!offer}/>
      </label>
      <button className={offer ? styles.destructive : styles.primary}>{offer ? 'Cancel and replace' : 'Send invitation'}</button>
    </form>;
  }

  const Container = expectedFirm ? 'div' : 'main';
  return <Container className={theme.theme + ' ' + styles.page}>
    <section>
      {expectedFirm ? <h2>Staff invitations</h2> : <h1>Staff invitations</h1>}
      <p>Invite a Firm Member using their individual work email. Check the exact spelling before sending.</p>
      <p role="status" aria-atomic="true">{busy ? 'Updating invitations…' : message}</p>
      {list && retry && <div>
        <p>Retrying keeps the same request. {retry.email && 'Work email ' + retry.email}
          {retry.reference && ' · Reference ' + retry.reference}</p>
        <button disabled={busy} onClick={() => refresh(retry)}>Retry {retry.operation}</button>
        <button disabled={busy} onClick={() => { setRetry(undefined); setMessage('Review pending invitations.'); reload.current?.focus(); }}>Dismiss</button>
      </div>}
      <button ref={reload} disabled={busy} onClick={() => refresh()}>Refresh list</button>
      {list && <fieldset key={list.firm} disabled={busy || !!retry}>
        <legend>New invitation</legend>
        {addressForm()}
        <h2>Pending invitations</h2>
        {!list.offers.length && <p>No pending invitations.</p>}
        {list.offers.map(offer => {
          const { reference, email, expiresAt, delivery } = offer;
          return <article key={reference} aria-label={email}>
            <h3>{email}</h3>
            <p>{outcomes[delivery]}</p>
            <p>Expires <time dateTime={expiresAt}>{new Date(expiresAt).toLocaleString(undefined, {
              month:'short', day:'numeric', hour:'numeric', minute:'2-digit', second:'2-digit', timeZoneName:'short',
            })}</time>. Resending keeps this deadline.</p>
            <p>Reference {reference}</p>
            {edit?.reference === reference ? <>
              {edit.operation === 'cancel'
                ? <button className={styles.destructive} onClick={() => submit(edit)}>Confirm cancellation</button>
                : <><p>This cancels the old invitation and starts a new one.</p>{addressForm(offer)}</>}
              <button key="back" autoFocus={edit.operation === 'cancel'} onClick={event => {
                const row = event.currentTarget.closest('article');
                setEdit(undefined);
                requestAnimationFrame(() => row?.querySelector<HTMLButtonElement>(
                  '[data-action="' + edit.operation + '"]')?.focus());
              }}>Go back</button>
            </> : <>
              {delivery === 'unknown'
                ? <button onClick={() => submit({ operation:'check', reference })}>Check delivery</button>
                : <button onClick={() => submit({ operation:'resend', reference })}>Resend</button>}
              <button data-action="correct" onClick={() => setEdit({ operation:'correct', reference })}>Correct email</button>
              <button data-action="cancel" onClick={() => setEdit({ operation:'cancel', reference })}>Cancel invitation</button>
            </>}
          </article>;
        })}
      </fieldset>}
    </section>
  </Container>;
}

export { Invitations };
