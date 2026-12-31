import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Workspace } from './Workspace';
import { StaffAccess } from './Members';
import { Invitations } from './Invitations';
import { SessionCountdown } from './SessionCountdown';
import styles from './Organization.module.css';

type Scope = {
  name: string;
  role: 'administrator' | 'member';
  member: string;
  firm: string;
  capabilities?: { inviteMembers: boolean; viewOwnProfile: boolean; manageMembers: boolean };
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

async function readProfile(scope: Scope): Promise<Profile | 'cutoff' | null> {
  const response = await request('profile', scope.member);
  if (response.status === 410) return 'cutoff';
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

function validEntry(entry: Scope | undefined): entry is Scope {
  if (typeof entry?.name !== 'string' || !entry.name.trim() || !entry.member || !entry.firm) return false;
  return entry.role === 'administrator' || (entry.role === 'member' && entry.capabilities?.viewOwnProfile === true);
}

function useOrganizationSession(onAccessEnded: () => void) {
  const [scope, setScope] = useState<Scope>();
  const [status, setStatus] = useState<Status>('checking');
  const ending = useRef(false);
  // A confirmed cutoff belongs to the signed-in organization, even when
  // the staff panel that requested it has already closed.
  const presented = useRef(false);
  function cutOff() {
    if (!presented.current) return;
    presented.current = false;
    onAccessEnded();
  }
  const channel = useRef<BroadcastChannel | null>(null);
  const unavailable = () => setStatus(previous => previous === 'open' ? 'unavailable' : previous);
  useEffect(() => {
    let current = true;
    const invalidate = () => {
      current = false;
      presented.current = false;
    };
    const { session, close } = watchSession(invalidate, () => {
      setScope(undefined);
      setStatus('unavailable');
    });
    channel.current = session;
    request('entry').then(async response => {
      const entry = response.status === 200 && await response.json();
      if (!current) return;
      if (response.status === 410) return onAccessEnded();
      // An expired cookie still blocks authentication. Let the user confirm
      // retirement through Back to sign-in before requesting new credentials.
      if (!validEntry(entry)) return setStatus('unavailable');
      window.history.replaceState(null, '', '/firm');
      presented.current = true;
      setScope(entry);
      setStatus('open');
    }).catch(() => { if (current) setStatus('unavailable'); });
    return close;
  }, []);

  async function end(restart = false) {
    if (ending.current) return;
    ending.current = true;
    presented.current = false;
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

  return { scope, status, unavailable, cutOff, end };
}

type ActionsProps = {
  scope: Scope;
  role: string;
  invite: boolean;
  toggleInvite(): void;
  cutOff(): void;
  unavailable(): void;
};

function InviteButton({ invite, toggleInvite }: Pick<ActionsProps, 'invite' | 'toggleInvite'>) {
  const { label, className } = invite
    ? { label: 'Back to organization', className: styles.secondary }
    : { label: 'Invite a Firm Member', className: styles.primary };
  return <button type="button" className={className} onClick={toggleInvite}>{label}</button>;
}

// Keep an uncertain invitation mounted while the user visits another panel.
function InvitationPanel({ scope, invite, unavailable, cutOff }: Omit<ActionsProps, 'role' | 'toggleInvite'>) {
  const [pending, setPending] = useState(false);
  return <>
    {(invite || pending) && <div hidden={!invite}>
      <Invitations expectedFirm={scope.firm} onDenied={unavailable} onAccessEnded={cutOff} retain={setPending} />
    </div>}
    {!invite && pending && <p role="status">Reopen invitations to check the pending action before sending again.</p>}
  </>;
}

function hasInvitationAction(scope: Scope) {
  return scope.role === 'administrator' && scope.capabilities?.inviteMembers === true;
}

function hasManagementAction(scope: Scope) {
  return scope.role === 'administrator' && scope.capabilities?.manageMembers === true;
}

function homeGuidance(scope: Scope) {
  if (hasManagementAction(scope)) return 'Review and manage access to your firm.';
  if (hasInvitationAction(scope)) return 'Invite staff and check the status of pending invitations.';
  if (scope.capabilities?.viewOwnProfile === true) return 'Check your name and work email on your profile.';
  return 'Check your firm and role. Contact support if you need help.';
}

function usePanels() {
  const [invite, setInvite] = useState(false);
  const [changing, setChanging] = useState(false);
  const [members, setMembers] = useState(false);
  const [profile, setProfile] = useState<Profile | 'loading'>();
  function close() {
    setInvite(false);
    setMembers(false);
    setProfile(undefined);
  }
  return {
    invite, setInvite, members, setMembers, profile, setProfile, changing, setChanging,
    close: changing || profile === 'loading' ? undefined : close,
  };
}

type PanelProps = Omit<ActionsProps, 'invite' | 'toggleInvite'> & { panels: ReturnType<typeof usePanels> };

function OrganizationActions({ scope, role, panels, unavailable, cutOff }: PanelProps) {
  const { members, setMembers, profile, setProfile, invite, setInvite, changing, setChanging } = panels;
  const canInvite = hasInvitationAction(scope);
  const canInspect = scope.capabilities?.viewOwnProfile === true;
  const atHome = !members && !invite;

  async function inspect() {
    if (!canInspect || profile) return;
    setProfile('loading');
    try {
      const result = await readProfile(scope);
      if (result === 'cutoff') return cutOff();
      if (!result) return unavailable();
      setProfile(result);
    } catch {
      unavailable();
    }
  }

  return <>
    {hasManagementAction(scope) && !profile && !invite &&
      <StaffAccess changing={changing} onChanging={setChanging}
        className={styles.profileAction} member={scope.member} open={members} toggle={() => setMembers(!members)}
        unavailable={unavailable} cutOff={cutOff} />}
    {canInvite && !members && !profile && <InviteButton invite={invite} toggleInvite={() => setInvite(!invite)} />}
    {canInspect && atHome &&
      <OwnProfile scope={scope} role={role} profile={profile} inspect={inspect} close={() => setProfile(undefined)} />}
    {canInvite && <InvitationPanel scope={scope} invite={invite} unavailable={unavailable} cutOff={cutOff} />}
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

function Organization({ onAccessEnded }: { onAccessEnded(): void }) {
  const { scope, status, unavailable, cutOff, end } = useOrganizationSession(onAccessEnded);
  const panels = usePanels();
  const heading = useRef<HTMLHeadingElement>(null);
  const source = useMemo(() => {
    async function sample(action: 'time' | 'continue') {
      const response = await request(action, scope?.member);
      if (response.status === 410) {
        cutOff();
        return null;
      }
      return response.status === 200 ? response.json() : null;
    }
    return { read: () => sample('time'), continueSession: () => sample('continue'), unavailable };
  }, [scope]);

  useLayoutEffect(() => {
    document.title = 'Organization | Principle';
    heading.current?.focus();
  }, [status, panels.invite]);

  const logout = <button type="button" className={styles.secondary} onClick={() => end()}>Sign out</button>;
  if (!scope || status !== 'open') {
    return <AccessStatus status={status} heading={heading} end={end} logout={logout} />;
  }

  const administrator = scope.role === 'administrator';
  const role = administrator ? 'Organization Administrator' : 'Firm Member';
  function goHome() {
    panels.close?.();
    heading.current?.focus();
  }
  return <Workspace homeHref="/firm" onHome={panels.close && goHome} session={<SessionCountdown source={source} />}
    context={{ title: 'Account security', body: <>
    <h3>Protect your account</h3>
    <p>Keep sign-in codes and invitation links private. Sign out before leaving a shared device.</p>
    <p>If you lose access to your authenticator, {administrator
      ? 'contact your Principle onboarding contact.'
      : 'ask your firm administrator for help.'}</p>
  </> }}
    workspace={<div className={styles.firm}>
      <h1 tabIndex={-1} ref={heading} aria-describedby="role">{scope.name}</h1>
      <p id="role" className={styles.role}>{role}</p>
      <p>{homeGuidance(scope)} Don’t enter client information here.</p>
      <OrganizationActions scope={scope} role={role} panels={panels}
        unavailable={unavailable} cutOff={cutOff} />
      {logout}
      <Help />
    </div>} />;
}

function retirePresentedSession() {
  return request('logout');
}

export { Help, Organization, retirePresentedSession };
