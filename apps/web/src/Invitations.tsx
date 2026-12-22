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

type InvitationsProps = {
  expectedFirm?: string;
  onDenied?: () => void;
  onAccessEnded: () => void;
  retain?: (pending: boolean) => void;
};

type Update = { cutoff?: boolean; uncertain?: Command; affected?: string; notice?: string };

async function send(command: Command): Promise<Update> {
  try {
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command),
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 410) return { cutoff: true };
    if (response.status === 200) {
      const affected = (await response.json()).reference;
      if (!affected || (command.operation === 'cancel' && affected !== command.reference)) {
        return { uncertain: command };
      }
      const notice = command.operation === 'cancel' ? 'Invitation cancelled.' : 'Invitation no longer pending.';
      return { affected, notice };
    }
    if (response.status === 409) {
      const notice = command.operation === 'cancel'
        ? 'Cancellation unconfirmed. If the invitation was accepted, cancelling it won’t remove access. Verify membership before taking further action.'
        : 'Action unconfirmed. Check the address and pending list before trying again.';
      return { uncertain: command, notice };
    }
  } catch {
    // A missing reply can follow a successful write. Recover with the same request ID only.
  }
  return { uncertain: command };
}

function reconcile(current: List, previous: List | undefined, update: Update, command?: Command) {
  const { affected, uncertain, notice } = update;
  if ((previous && previous.firm !== current.firm) || (uncertain && uncertain.firm !== current.firm)) {
    return { retry: undefined, message: 'Your firm changed. Review the current list.' };
  }
  if (affected && command?.operation !== 'cancel') {
    const offer = current.offers.find(item => item.reference === affected);
    if (offer) return { retry: uncertain, message: 'Latest update. ' + outcomes[offer.delivery] };
  }
  const summary = uncertain ? 'Action unconfirmed. Review the list or retry the same request.' :
    current.offers.length + ' pending invitations.';
  return { retry: uncertain, message: notice || summary };
}

function useRefreshFocus(busy: boolean) {
  const reload = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  useLayoutEffect(() => {
    if (!busy && restore.current) {
      restore.current = false;
      reload.current?.focus();
    }
  }, [busy]);
  return { reload, restore };
}

async function readList(update: Update, { onAccessEnded, onDenied, expectedFirm }: InvitationsProps): Promise<List | undefined> {
  const response = await fetch(endpoint, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
  if (response.status === 410) {
    onAccessEnded();
    return;
  }
  if (response.status === 403) {
    update.uncertain = undefined;
    onDenied?.();
  }
  if (!response.ok) throw new Error('Invitation list unavailable');
  const current: List = await response.json();
  if (expectedFirm && current.firm !== expectedFirm) {
    onDenied?.();
    return;
  }
  return current;
}

function useInvitations(props: InvitationsProps) {
  const { onAccessEnded, retain } = props;
  const [list, setList] = useState<List>();
  const [message, setMessage] = useState('Loading invitations…');
  const [busy, setBusy] = useState(true);
  const [retry, setRetry] = useState<Command>();
  const [edit, setEdit] = useState<Action>();
  // Keep the original action ID through panel changes until resolved or dismissed.
  useLayoutEffect(() => { retain?.(busy || !!retry); }, [busy, retry, retain]);
  const { reload, restore } = useRefreshFocus(busy);
  const active = useRef(false);

  async function refresh(command?: Command) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setEdit(undefined);
    const update: Update = command ? await send(command) : { uncertain: retry };
    try {
      if (update.cutoff) return onAccessEnded();
      const current = await readList(update, props);
      if (!current) return;
      setList(current);
      const next = reconcile(current, list, update, command);
      setRetry(next.retry);
      setMessage(next.message);
    } catch {
      setList(undefined);
      setRetry(update.uncertain);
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
    const restorePage = (event: PageTransitionEvent) => { if (event.persisted) window.location.reload(); };
    window.addEventListener('pageshow', restorePage);
    return () => window.removeEventListener('pageshow', restorePage);
  }, []);

  function submit(action: Action) {
    if (list) void refresh({ ...action, firm: list.firm, requestId: crypto.randomUUID() });
  }

  function dismiss() {
    setRetry(undefined);
    setMessage('Review pending invitations.');
    reload.current?.focus();
  }
  return { list, message, busy, retry, edit, setEdit, refresh, submit, dismiss, reload };
}

type Submit = (action: Action) => void;
function AddressForm({ offer, submit }: { offer?: Offer; submit: Submit }) {
  const action = offer
    ? { command: { operation: 'correct', reference: offer.reference }, label: 'New work email',
        button: 'Cancel and replace', className: styles.destructive } as const
    : { command: { operation: 'issue' }, label: 'Work email', button: 'Send invitation', className: styles.primary } as const;
  return <form onSubmit={event => {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get('address'));
    submit({ ...action.command, email });
    event.currentTarget.reset();
  }}>
    <label>{action.label}
      <input name="address" inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false}
        required maxLength={254} pattern="[^\s@]+@[^\s@]+\.[^\s@]+" autoFocus={!!offer}/>
    </label>
    <button className={action.className}>{action.button}</button>
  </form>;
}

type RowProps = { offer: Offer; edit?: Action; setEdit(edit?: Action): void; submit: Submit };

function InvitationControls({ offer, edit, setEdit, submit }: RowProps) {
  const { reference, delivery } = offer;
  if (edit?.reference === reference) {
    const cancelling = edit.operation === 'cancel';
    return <>
      {cancelling
        ? <button className={styles.destructive} onClick={() => submit(edit)}>Confirm cancellation</button>
        : <><p>This cancels the old invitation and starts a new one.</p><AddressForm offer={offer} submit={submit} /></>}
      <button key="back" autoFocus={cancelling} onClick={event => {
        const row = event.currentTarget.closest('article');
        setEdit(undefined);
        requestAnimationFrame(() => row?.querySelector<HTMLButtonElement>(
          '[data-action="' + edit.operation + '"]')?.focus());
      }}>Go back</button>
    </>;
  }
  return <>
    {delivery === 'unknown'
      ? <button onClick={() => submit({ operation: 'check', reference })}>Check delivery</button>
      : <button onClick={() => submit({ operation: 'resend', reference })}>Resend</button>}
    <button data-action="correct" onClick={() => setEdit({ operation: 'correct', reference })}>Correct email</button>
    <button data-action="cancel" onClick={() => setEdit({ operation: 'cancel', reference })}>Cancel invitation</button>
  </>;
}

function InvitationRow({ offer, edit, setEdit, submit }: RowProps) {
  const { reference, email, expiresAt, delivery } = offer;
  return <article aria-label={email}>
    <h3>{email}</h3>
    <p>{outcomes[delivery]}</p>
    <p>Expires <time dateTime={expiresAt}>{new Date(expiresAt).toLocaleString(undefined, {
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
    })}</time>. Resending keeps this deadline.</p>
    <p>Reference {reference}</p>
    <InvitationControls offer={offer} edit={edit} setEdit={setEdit} submit={submit} />
  </article>;
}

function Invitations(props: InvitationsProps) {
  const { expectedFirm } = props;
  const { list, message, busy, retry, edit, setEdit, refresh, submit, dismiss, reload } = useInvitations(props);
  const { Container, Heading } = expectedFirm
    ? { Container: 'div', Heading: 'h2' } as const
    : { Container: 'main', Heading: 'h1' } as const;
  return <Container className={theme.theme + ' ' + styles.page}>
    <section>
      <Heading>Staff invitations</Heading>
      <p>Invite a Firm Member using their individual work email. Check the exact spelling before sending.</p>
      <p role="status" aria-atomic="true">{busy ? 'Updating invitations…' : message}</p>
      {list && retry && <div>
        <p>Retrying keeps the same request. {retry.email && 'Work email ' + retry.email}
          {retry.reference && ' · Reference ' + retry.reference}</p>
        <button disabled={busy} onClick={() => refresh(retry)}>Retry {retry.operation}</button>
        <button disabled={busy} onClick={dismiss}>Dismiss</button>
      </div>}
      <button ref={reload} disabled={busy} onClick={() => refresh()}>Refresh list</button>
      {list && <fieldset key={list.firm} disabled={busy || !!retry}>
        <legend>New invitation</legend>
        <AddressForm submit={submit} />
        <h2>Pending invitations</h2>
        {!list.offers.length && <p>No pending invitations.</p>}
        {list.offers.map(offer => <InvitationRow key={offer.reference} offer={offer}
          edit={edit} setEdit={setEdit} submit={submit} />)}
      </fieldset>}
    </section>
  </Container>;
}

export { Invitations };
