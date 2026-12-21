import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Invitations } from './Invitations';
import { SessionCountdown } from './SessionCountdown';
import styles from './Organization.module.css';

type Scope = {
  name: string;
  role: 'administrator';
  member: string;
  firm: string;
  capabilities?: { inviteMembers: boolean };
};
type Status = 'checking' | 'open' | 'unavailable' | 'ending' | 'uncertain' | 'ended';

function request(action: 'entry' | 'time' | 'continue' | 'logout', member?: string) {
  return fetch('/api/organization/' + action, {
    method: 'POST', cache: 'no-store', redirect: 'error', credentials: 'same-origin',
    headers: { 'content-type': 'application/json', ...(member ? { 'x-principle-member': member } : {}) },
    signal: AbortSignal.timeout(9000),
  });
}

function Help() {
  return <details>
    <summary>Access, privacy and accessibility help</summary>
    <p>Lost access or changed phones? Ask your existing Principle onboarding contact for verified recovery or a fresh sign-in. Never share codes or invitation links.</p>
    <p>For support, privacy requests or accessible alternatives, use the same contact. Use only synthetic information and sign out on shared devices.</p>
    <p>Use Tab to move between controls and Enter to select. You can zoom in without leaving the page.</p>
  </details>;
}

function watchSession(invalidate: () => void, signedOut: () => void) {
  const hide = () => {
    invalidate();
    document.body.hidden = true;
  };
  const restore = (event: PageTransitionEvent) => { if (event.persisted) window.location.reload(); };
  const session = new BroadcastChannel('principle-session');
  session.onmessage = () => {
    invalidate();
    signedOut();
  };
  window.addEventListener('pagehide', hide);
  window.addEventListener('pageshow', restore);
  function close() {
    invalidate();
    session.close();
    window.removeEventListener('pagehide', hide);
    window.removeEventListener('pageshow', restore);
  }
  return { session, close };
}

function useOrganizationSession() {
  const [scope, setScope] = useState<Scope>();
  const [status, setStatus] = useState<Status>('checking');
  const ending = useRef(false);
  const channel = useRef<BroadcastChannel | null>(null);
  const unavailable = () => setStatus(previous => previous === 'open' ? 'unavailable' : previous);
  useEffect(() => {
    let current = true;
    const invalidate = () => { current = false; };
    const { session, close } = watchSession(invalidate, () => {
      setScope(undefined);
      setStatus('unavailable');
    });
    channel.current = session;
    request('entry').then(async response => {
      const entry = response.status === 200 && await response.json();
      if (!current) return;
      if (!entry?.name || entry.role !== 'administrator' || !entry.member || !entry.firm) return setStatus('unavailable');
      setScope(entry);
      setStatus('open');
    }).catch(() => { if (current) setStatus('unavailable'); });
    return close;
  }, []);

  async function end(restart = false) {
    if (ending.current) return;
    ending.current = true;
    setStatus('ending');
    try {
      const response = await request('logout', scope?.member);
      if (response.status !== 204) return setStatus('uncertain');
      setScope(undefined);
      setStatus('ended');
      channel.current?.postMessage('closed');
      if (restart) window.location.replace('/sign-in');
    } catch {
      setStatus('uncertain');
    } finally {
      ending.current = false;
    }
  }

  return { scope, status, unavailable, end };
}

type StatusProps = {
  status: Status;
  heading: React.RefObject<HTMLHeadingElement | null>;
  end(restart?: boolean): Promise<void>;
  logout: React.ReactNode;
};

const accessTitles: Record<Status, string> = {
  checking: 'Checking access…',
  ending: 'Signing out…',
  ended: 'You signed out',
  uncertain: 'Sign-out unconfirmed',
  unavailable: 'We couldn’t verify access',
  // An open session without a verified scope cannot display firm details.
  open: 'We couldn’t verify access',
};

function AccessStatus({ status, heading, end, logout }: StatusProps) {
  return <main className={styles.home}>
    <h1 tabIndex={-1} ref={heading}>{accessTitles[status]}</h1>
    {status === 'uncertain' && <p>Your session may still be active. Try signing out again.</p>}
    {status === 'unavailable' && <p>Sign in again with your invited work email or ask your onboarding contact for help.</p>}
    {(status === 'unavailable' || status === 'uncertain') && logout}
    {(status === 'ended' || status === 'unavailable') &&
      <button className={styles.primary} type="button" onClick={() => status === 'ended' ? window.location.replace('/sign-in') : void end(true)}>Back to sign-in</button>}
    <Help />
  </main>;
}

function Organization() {
  const { scope, status, unavailable, end } = useOrganizationSession();
  const [invite, setInvite] = useState(false);
  const [pending, setPending] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const source = useMemo(() => {
    async function sample(action: 'time' | 'continue') {
      const response = await request(action, scope?.member);
      return response.status === 200 ? response.json() : null;
    }
    return { read: () => sample('time'), continueSession: () => sample('continue'), unavailable };
  }, [scope]);

  useLayoutEffect(() => {
    document.title = 'Organization | Principle';
    heading.current?.focus();
  }, [status, invite]);

  const logout = <button type="button" className={styles.secondary} onClick={() => end()}>Sign out</button>;
  if (!scope || status !== 'open') {
    return <AccessStatus status={status} heading={heading} end={end} logout={logout} />;
  }

  const canInvite = scope.capabilities?.inviteMembers === true;
  return <main className={styles.home}>
    <h1 tabIndex={-1} ref={heading}>{scope.name}</h1>
    <p className={styles.role}>Organization Administrator</p>
    <p>
      {canInvite && 'Use this pilot to set up your team and verify staff access. '}
      Use synthetic data only. Don’t enter real client information.
    </p>
    <SessionCountdown source={source} />
    {canInvite && <>
      <button type="button" className={invite ? styles.secondary : styles.primary} onClick={() => setInvite(!invite)}>
        {invite ? 'Back to organization' : 'Invite a Firm Member'}
      </button>
      {(invite || pending) && <div hidden={!invite}>
        <Invitations expectedFirm={scope.firm} onDenied={unavailable} retain={setPending} />
      </div>}
      {!invite && pending && <p role="status">Reopen invitations to check the pending action before sending again.</p>}
    </>}
    {logout}
    <Help />
  </main>;
}

function retirePresentedSession() {
  return request('logout');
}

export { Help, Organization, retirePresentedSession };
