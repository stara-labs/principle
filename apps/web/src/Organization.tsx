import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Invitations } from './Invitations';
import { SessionCountdown } from './SessionCountdown';
import styles from './Organization.module.css';

type Scope = {
  name: string;
  role: 'administrator' | 'member';
  member: string;
  firm: string;
  capabilities?: { inviteMembers: boolean; viewOwnProfile: boolean };
};
type Profile = { displayName: string; email: string };
type Status = 'checking' | 'open' | 'unavailable' | 'ending' | 'uncertain' | 'ended';

function request(action: 'entry' | 'profile' | 'time' | 'continue' | 'logout', member?: string) {
  return fetch('/api/organization/' + action, {
    method: 'POST', cache: 'no-store', redirect: 'error', credentials: 'same-origin',
    headers: { 'content-type': 'application/json', ...(member ? { 'x-principle-member': member } : {}) },
    signal: AbortSignal.timeout(9000),
  });
}

function Help() {
  return <details>
    <summary>Access, privacy and accessibility help</summary>
    <p>Lost access or changed phones? Firm Members should ask an authorized firm administrator for help. If you’re locked out as an administrator, contact your existing Principle onboarding contact.</p>
    <p>After a reset, enroll a replacement authenticator and sign in again. Never share codes or invitation links.</p>
    <p>For support, privacy requests or accessible alternatives, use the same contact. Sign out on shared devices.</p>
    <p>Use Tab to move between controls and Enter to select. You can zoom in without leaving the page.</p>
  </details>;
}

type ProfileProps = {
  scope: Scope;
  role: string;
  profile: Profile | 'loading' | undefined;
  inspect(): Promise<void>;
  close(): void;
};

function OwnProfile({ scope, role, profile, inspect, close }: ProfileProps) {
  const profileButton = useRef<HTMLButtonElement>(null);
  const profileHeading = useRef<HTMLHeadingElement>(null);
  const restoreProfileFocus = useRef(false);

  useLayoutEffect(() => {
    if (profile && profile !== 'loading') profileHeading.current?.focus();
    if (!profile && restoreProfileFocus.current) {
      restoreProfileFocus.current = false;
      profileButton.current?.focus();
    }
  }, [profile]);

  if (!profile || profile === 'loading') {
    const style = scope.role === 'administrator' ? styles.profileAction : styles.primary;
    return <>
      <button ref={profileButton} type="button" className={style}
        onClick={inspect} aria-disabled={!!profile}>View your profile</button>
      {profile === 'loading' && <p role="status">Checking your profile…</p>}
    </>;
  }
  return <section aria-labelledby="profile-title">
    <h2 id="profile-title" tabIndex={-1} ref={profileHeading}>Your profile</h2>
    <dl>
      <dt>Name</dt><dd><bdi>{profile.displayName}</bdi></dd>
      <dt>Verified work email</dt><dd><bdi>{profile.email}</bdi></dd>
      <dt>Role</dt><dd>{role}</dd>
      <dt>Firm</dt><dd>{scope.name}</dd>
    </dl>
    <button type="button" className={styles.profileAction} onClick={() => {
      restoreProfileFocus.current = true;
      close();
    }}>Back to organization</button>
  </section>;
}

async function readProfile(scope: Scope): Promise<Profile | null> {
  const response = await request('profile', scope.member);
  if (response.status !== 200) return null;
  const result = await response.json();
  if (result?.role !== scope.role || result.name !== scope.name) return null;
  const { displayName, email } = result;
  if (typeof displayName !== 'string' || !displayName.trim() ||
      typeof email !== 'string' || !email.trim()) return null;
  return { displayName, email };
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
      if (typeof entry?.name !== 'string' || !entry.name.trim() || !entry.member || !entry.firm ||
          !(entry.role === 'administrator' || (entry.role === 'member' && entry.capabilities?.viewOwnProfile === true))) {
        return setStatus('unavailable');
      }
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

type ActionsProps = {
  scope: Scope;
  role: string;
  invite: boolean;
  toggleInvite(): void;
  unavailable(): void;
};

// Keep an uncertain invitation mounted while the user visits another panel.
function InvitationPanel({ scope, invite, unavailable }: Omit<ActionsProps, 'role' | 'toggleInvite'>) {
  const [pending, setPending] = useState(false);
  return <>
    {(invite || pending) && <div hidden={!invite}>
      <Invitations expectedFirm={scope.firm} onDenied={unavailable} retain={setPending} />
    </div>}
    {!invite && pending && <p role="status">Reopen invitations to check the pending action before sending again.</p>}
  </>;
}

function hasInvitationAction(scope: Scope) {
  return scope.role === 'administrator' && scope.capabilities?.inviteMembers === true;
}

function homeGuidance(scope: Scope) {
  if (hasInvitationAction(scope)) return 'Invite staff and check the status of pending invitations.';
  if (scope.capabilities?.viewOwnProfile === true) return 'Check your name and work email on your profile.';
  return 'Check your firm and role. Contact support if you need help.';
}

function OrganizationActions({ scope, role, invite, toggleInvite, unavailable }: ActionsProps) {
  const [profile, setProfile] = useState<Profile | 'loading'>();
  const canInvite = hasInvitationAction(scope);

  async function inspect() {
    if (scope.capabilities?.viewOwnProfile !== true || profile) return;
    setProfile('loading');
    try {
      const result = await readProfile(scope);
      if (!result) return unavailable();
      setProfile(result);
    } catch {
      unavailable();
    }
  }

  return <>
    {canInvite && !profile && <button type="button" className={invite ? styles.secondary : styles.primary} onClick={toggleInvite}>
      {invite ? 'Back to organization' : 'Invite a Firm Member'}
    </button>}
    {scope.capabilities?.viewOwnProfile === true && !invite &&
      <OwnProfile scope={scope} role={role} profile={profile} inspect={inspect} close={() => setProfile(undefined)} />}
    {canInvite && <InvitationPanel scope={scope} invite={invite} unavailable={unavailable} />}
  </>;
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

  const administrator = scope.role === 'administrator';
  const role = administrator ? 'Organization Administrator' : 'Firm Member';
  return <main className={styles.home}>
    <h1 tabIndex={-1} ref={heading} aria-describedby="role">{scope.name}</h1>
    <p id="role" className={styles.role}>{role}</p>
    <p>{homeGuidance(scope)} Don’t enter client information here.</p>
    <SessionCountdown source={source} />
    <OrganizationActions scope={scope} role={role} invite={invite} toggleInvite={() => setInvite(!invite)}
      unavailable={unavailable} />
    {logout}
    <Help />
  </main>;
}

function retirePresentedSession() {
  return request('logout');
}

export { Help, Organization, retirePresentedSession };
