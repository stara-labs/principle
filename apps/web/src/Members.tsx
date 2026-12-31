import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Authenticator } from './Authenticator';
import styles from './Members.module.css';

type Member = {
  id: string;
  version: string;
  name: string;
  email: string;
  status: 'active' | 'suspended' | 'removed';
  role: 'administrator' | 'member';
};
type Directory = { tenant: string; members: Member[] };
type Operation = 'suspend' | 'reactivate' | 'remove';
type Review = { target: Member; operation: Operation };
type Props = {
  member: string;
  onDenied(): void;
  onAccessEnded(): void;
  onChanging(busy: boolean): void;
};

const roles = { administrator: 'Organization Administrator', member: 'Firm Member' };
const statuses = { active: 'Active', suspended: 'Suspended', removed: 'Removed' };
const titles = { suspend: 'Suspend access?', reactivate: 'Reactivate membership?', remove: 'Remove from firm?' };

function validMember(value: unknown): value is Member {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<Member>;
  return [item.id, item.version, item.name, item.email].every(text => typeof text === 'string' && text.trim())
    && (item.role === 'administrator' || item.role === 'member')
    && (item.status === 'active' || item.status === 'suspended' || item.status === 'removed');
}

function validDirectory(value: unknown, member: string): value is Directory {
  if (!value || typeof value !== 'object') return false;
  const { members, tenant } = value as Partial<Directory>;
  return typeof tenant === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(tenant)
    && Array.isArray(members) && members.every(validMember)
    && members.some(item => item.id === member && item.role === 'administrator' && item.status === 'active')
    && new Set(members.map(item => item.id)).size === members.length;
}

function Identity({ target, self }: { target: Member; self?: boolean }) {
  return <div className={styles.identity}>
    <h3><bdi>{target.name}</bdi>{self && ' (you)'}</h3>
    <p>{target.email !== target.name && <><bdi>{target.email}</bdi> · </>}{roles[target.role]} · {statuses[target.status]}</p>
  </div>;
}

function request(member: string, command?: object) {
  const { path, body } = command
    ? { path: '/api/admin/members/change', body: JSON.stringify(command) }
    : { path: '/api/admin/members', body: undefined };
  return fetch(path, {
    method: 'POST', cache: 'no-store', redirect: 'error', credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-principle-member': member },
    body, signal: AbortSignal.timeout(18000),
  });
}

async function submit(member: string, { target, operation }: Review, token: string | null,
  shouldStop: (response: Response) => boolean) {
  try {
    const response = await request(member, { target: target.id, version: target.version, role: target.role,
      operation, requestId: crypto.randomUUID(), token });
    if (shouldStop(response)) return;
    if (response.status === 409) return 'Change unavailable. Review current access and verify your account if needed.';
    if (response.status === 200) {
      const result = await response.json();
      if (result?.outcome === 'changed') return 'Access updated.';
      if (result?.outcome === 'replayed') return 'Already processed. Check the current status.';
    }
  } catch { /* A lost reply cannot establish whether the command committed. Never resend it. */ }
  return 'Change unconfirmed. Check the current status before taking further action.';
}

async function loadDirectory(member: string, shouldStop: (response: Response) => boolean) {
  const response = await request(member);
  if (shouldStop(response)) return;
  const current: unknown = response.status === 200 && await response.json();
  if (!validDirectory(current, member)) throw new Error('Invalid directory');
  return { directory: current, message: current.members.length === 1 ? 'No other staff to display.' : '' };
}

function useDirectory({ member, onDenied, onAccessEnded, onChanging }: Props, closeReview: () => void) {
  const [directory, setDirectory] = useState<Directory>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const active = useRef(false);
  const mounted = useRef(false);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function shouldStop(response: Response) {
    // A cutoff belongs to the session even after the staff panel closes.
    if (response.status === 410) onAccessEnded();
    else if (!mounted.current) return true;
    else if (response.status === 403) onDenied();
    else return false;
    return true;
  }

  // Serialize changes with the read that confirms current access. A refresh
  // may retry the read, but never repeats an unconfirmed write.
  async function refresh(change?: Review, token: string | null = null) {
    if (active.current || !mounted.current) return;
    active.current = true;
    setBusy(true);
    setDirectory(undefined);
    let notice = '';
    try {
      if (change) {
        onChanging(true);
        closeReview();
        const result = await submit(member, change, token, shouldStop);
        if (!result || !mounted.current) return;
        notice = result;
      }
      const current = await loadDirectory(member, shouldStop);
      if (!current) return;
      setDirectory(current.directory);
      setMessage(notice || current.message);
    } catch {
      setMessage((notice ? notice + ' ' : '') + 'Staff list unavailable. Refresh before taking further action.');
    } finally {
      active.current = false;
      setBusy(false);
      if (change) onChanging(false);
    }
  }

  useEffect(() => { void refresh(); }, []);

  return { directory, busy, message, setMessage, refresh };
}

type ConfirmationProps = {
  change: Review;
  tenant: string;
  cancel(message?: string): void;
  apply(change: Review, token?: string): void;
};

function confirmationDetails({ target, operation }: Review) {
  if (operation === 'reactivate') {
    return {
      label: 'Restore as ' + roles[target.role],
      className: styles.primary,
      effects: <p>Restore this membership as {roles[target.role]}. They must sign in again with MFA. Old sessions stay closed. No new invitation is needed. If their email changed, ask support to verify it first.</p>,
    };
  }
  const action = operation === 'remove'
    ? { label: 'Remove permanently', consequence: 'Removal is permanent. Their history stays on file. For temporary leave, use suspension.' }
    : { label: 'Confirm suspension', consequence: 'You can reactivate this membership later.' };
  return {
    label: action.label,
    className: styles.destructive,
    effects: <>
      <p>{action.consequence}</p>
      <p>Access to this firm ends immediately. All their sessions here will close and their pending invitations will be cancelled. Other memberships stay intact.</p>
    </>,
  };
}

function Confirmation({ change, tenant, cancel, apply }: ConfirmationProps) {
  const { target, operation } = change;
  const { label, className, effects } = confirmationDetails(change);
  const admin = target.role === 'administrator';
  const [verify, setVerify] = useState(false);
  const authorizing = useRef<Review>(undefined);
  useLayoutEffect(() => () => { authorizing.current = undefined; }, []);

  function confirm() {
    if (!admin) return void apply(change);
    authorizing.current = change;
    setVerify(true);
  }

  function finishVerification(token: string | null) {
    // A late result must not submit a cancelled or superseded review.
    if (authorizing.current !== change) return;
    authorizing.current = undefined;
    if (token) return void apply(change, token);
    cancel('Verification failed. No change submitted. Review access and verify your account again.');
  }

  return <>
    <div id="review-member"><Identity target={target} /></div>
    <div id="consequences" className={styles.effects}>
      {effects}
      {admin && <p>Verify your own account to change administrator access. We’ll request a notification for your firm.</p>}
    </div>
    {verify ? <Authenticator reauthorize={operation} tenant={tenant} complete={finishVerification} /> :
      <button type="button" className={className} onClick={confirm}>{label}</button>}
    <button type="button" onClick={() => {
      authorizing.current = undefined;
      cancel();
    }}>Cancel</button>
  </>;
}

function Members(props: Props) {
  const { member } = props;
  const [review, setReview] = useState<Review>();
  const { directory, busy, message, setMessage, refresh } = useDirectory(props, () => setReview(undefined));
  const origin = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useLayoutEffect(() => {
    if (!review && origin.current?.isConnected) origin.current.focus();
    else heading.current?.focus();
    if (!review) origin.current = null;
  }, [review]);

  function cancel(reason?: string) {
    setReview(undefined);
    if (reason) setMessage(reason);
  }

  function action(target: Member, operation: Operation, label: string) {
    return <button type="button" aria-label={label + ' · ' + target.email} onClick={event => {
      origin.current = event.currentTarget;
      setMessage('');
      setReview({ target, operation });
    }}>{label}</button>;
  }

  const { title, description } = review
    ? { title: titles[review.operation], description: 'review-member consequences' }
    : { title: 'Staff access', description: undefined };
  return <section aria-labelledby="staff-heading" className={styles.panel}>
    <h2 id="staff-heading" ref={heading} tabIndex={-1} aria-describedby={description}>
      {title}
    </h2>
    <p role="status" aria-atomic="true">{busy ? 'Checking staff access…' : message}</p>
    {review && directory && <Confirmation change={review} tenant={directory.tenant} apply={refresh} cancel={cancel} />}
    <div className={styles.list} hidden={!!review}>
      <button type="button" aria-disabled={busy} onClick={() => refresh()}>Refresh staff list</button>
      {directory?.members.map(target => <article key={target.id} aria-label={target.name + ' · ' + target.email}>
        <Identity target={target} self={target.id === member} />
        {target.id !== member && target.status !== 'removed' && <div className={styles.actions}>
          {target.status === 'active' ? action(target, 'suspend', 'Suspend') : action(target, 'reactivate', 'Reactivate')}
          {action(target, 'remove', 'Remove from firm')}
        </div>}
      </article>)}
    </div>
  </section>;
}

type StaffAccessProps = {
  className: string;
  member: string;
  open: boolean;
  changing: boolean;
  onChanging(busy: boolean): void;
  toggle(): void;
  unavailable(): void;
  cutOff(): void;
};

function StaffAccess({ className, member, open, toggle, changing, onChanging, unavailable, cutOff }: StaffAccessProps) {
  const manage = useRef<HTMLButtonElement>(null);
  return <>
    <button ref={manage} type="button" className={className} disabled={changing} onClick={() => {
      toggle();
      if (open) manage.current?.focus();
    }}>{open ? 'Back to organization' : 'Manage staff access'}</button>
    {open && <Members member={member} onDenied={unavailable} onAccessEnded={cutOff} onChanging={onChanging} />}
  </>;
}

export { StaffAccess };
