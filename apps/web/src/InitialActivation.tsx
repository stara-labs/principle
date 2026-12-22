import React, { useLayoutEffect, useRef, useState } from 'react';
import { Help, retirePresentedSession } from './Organization';
import { EntryFailure } from './EntryFailure';
import styles from './EntryFailure.module.css';
import { Authenticator } from './Authenticator';

function SignIn({ hint, accessEnded }: { hint?: string; accessEnded?: boolean }) {
  const [tenant, setTenant] = useState(hint ?? '');
  const [status, setStatus] = useState<'access' | 'provider' | 'checking'>();
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    document.title = 'Sign in | Principle';
    heading.current?.focus();
  }, [status, tenant]);
  async function restart() {
    setStatus('checking');
    try {
      if ((await retirePresentedSession()).status !== 204) return setStatus('provider');
      setTenant('');
      setStatus(undefined);
    } catch {
      setStatus('provider');
    }
  }
  if (status === 'checking') return <main className={styles.entry}><p role="status">Checking access…</p></main>;
  if (status) return <EntryFailure reason={status} startSignIn={restart} />;
  if (!tenant) return <main className={styles.entry}>
    <h1 tabIndex={-1} ref={heading} aria-describedby={accessEnded ? 'access-ended' : undefined}>Return to your firm</h1>
    {accessEnded && <p id="access-ended">You no longer have access to this firm. Contact your firm administrator if you think this is a mistake.</p>}
    <p id="firm-instruction">Use the firm code supplied by your onboarding contact. Never enter a sign-in code or invitation link here.</p>
    <form method="post" onSubmit={event => {
      event.preventDefault();
      setTenant(String(new FormData(event.currentTarget).get('firm')));
    }}>
      <label>Firm code<input aria-describedby="firm-instruction" required name="firm" autoComplete="off" pattern="[A-Za-z0-9\-]{1,128}" /></label>
      <button>Continue</button>
    </form>
    <Help />
  </main>;
  return <Authenticator returning tenant={tenant} complete={async (token, reason) => {
    if (!token) return setStatus(reason === 'provider' ? 'provider' : 'access');
    setStatus('checking');
    try {
      const response = await fetch('/api/initial/sign-in', {
        method: 'POST', cache: 'no-store', redirect: 'error', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
        signal: AbortSignal.timeout(12000),
      });
      if (response.status === 204) return window.location.replace('/organization');
      setStatus('access');
    } catch {
      setStatus('provider');
    }
  }} />;
}

function AcceptStaffInvitation({ accept }: { accept(displayName: string): void }) {
  return <form method="post" onSubmit={event => {
    event.preventDefault();
    const displayName = String(new FormData(event.currentTarget).get('displayName')).trim();
    accept(displayName);
  }}>
    <label>Display name
      <input name="displayName" autoComplete="off" required maxLength={128} pattern={String.raw`.*\S.*`}
        aria-describedby="name-help" />
    </label>
    <p id="name-help">Enter your name as you’d like it to appear on your profile. Your firm’s administrators can see it.</p>
    <button>Accept invitation</button>
  </form>;
}

type ActivationState = 'ready' | 'signin' | 'confirm' | 'busy' | 'uncertain' | 'retire' | 'return'
  | 'access' | 'enrollment' | 'provider' | 'invitation';

function readOffer() {
  const fields = window.location.hash.slice(1).split('/');
  const [firm, invitation, tenant] = fields;
  const identifier = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  if (fields.length !== 3 || !/^[A-Za-z0-9_-]{1,128}$/.test(tenant)
      || !identifier.test(firm) || !identifier.test(invitation)) return null;
  return { firm, invitation, tenant };
}

const memberSetup = {
  staff: true, path: '/join', endpoint: '/api/staff/', title: 'Firm Member setup | Principle',
  role: 'Firm Member', contact: 'firm administrator', heading: 'Set up Firm Member access',
};

const adminSetup = {
  staff: false, path: '/activate', endpoint: '/api/initial/', title: 'Administrator setup | Principle',
  role: 'Organization Administrator', contact: 'Principle onboarding contact', heading: 'Set up administrator access',
};

type Setup = typeof memberSetup;

function useOfferPage(setup: Setup, state: ActivationState, proof: React.RefObject<string | null>) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    window.history.replaceState(null, '', setup.path);
    document.title = setup.title;
    heading.current?.focus();
  }, [state, setup]);

  useLayoutEffect(() => {
    const restart = () => window.location.reload();
    const discard = () => { proof.current = null; };
    const resume = (event: PageTransitionEvent) => { if (event.persisted) restart(); };
    window.addEventListener('hashchange', restart);
    window.addEventListener('pagehide', discard);
    window.addEventListener('pageshow', resume);
    return () => {
      window.removeEventListener('hashchange', restart);
      window.removeEventListener('pagehide', discard);
      window.removeEventListener('pageshow', resume);
    };
  }, []);

  return heading;
}

function verificationName(data: { name?: unknown } | null) {
  return typeof data?.name === 'string' && data.name ? data.name : null;
}

function useActivation(setup: Setup) {
  const [offer] = useState(readOffer);
  const [name, setName] = useState('');
  const proof = useRef<string | null>(null);
  const [state, setState] = useState<ActivationState>('ready');
  const heading = useOfferPage(setup, state, proof);
  const submitting = useRef(false);

  async function recover() {
    if (submitting.current) return;
    submitting.current = true;
    try {
      // A lost reply can still leave a credential in the browser.
      if ((await retirePresentedSession()).status === 204) return setState('return');
    } catch {
      // No new sign-in until retirement is confirmed.
    } finally {
      submitting.current = false;
    }
    setState('retire');
  }

  async function activate(resultToken?: string | null, displayName?: string) {
    if (!offer || submitting.current) return;
    submitting.current = true;
    setState('busy');
    const confirming = state === 'confirm';
    try {
      const { token, operation } = confirming
        ? { token: proof.current, operation: 'activation' }
        : { token: resultToken, operation: 'verification' };
      proof.current = null;
      if (!token) return setState('enrollment');
      const result = await fetch(setup.endpoint + operation, {
        method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(18000),
        body: JSON.stringify({ firm: offer.firm, invitation: offer.invitation, token, displayName }),
      });
      if (confirming) {
        if (result.status === 204) return window.location.replace('/organization');
        return setState('uncertain');
      }
      if (result.status !== 200) return setState('invitation');
      const verifiedName = verificationName(await result.json());
      if (!verifiedName) return setState('invitation');
      proof.current = token;
      setName(verifiedName);
      setState('confirm');
    } catch {
      setState(confirming ? 'uncertain' : 'provider');
    } finally {
      submitting.current = false;
    }
  }

  return { offer, name, heading, state, setState, activate, recover };
}

function restartableFailure(state: ActivationState) {
  return ['provider', 'access', 'enrollment', 'invitation'].includes(state);
}

type ConfirmProps = {
  setup: Setup;
  name: string;
  heading: React.RefObject<HTMLHeadingElement | null>;
  accept(displayName?: string): void;
};

function ConfirmInvitation({ setup, name, heading, accept }: ConfirmProps) {
  return <main className={styles.entry}>
    <h1 ref={heading} tabIndex={-1} aria-describedby="confirmation">Join {name} as {setup.role}?</h1>
    <p id="confirmation">If this is not your firm, close this page and contact {'your ' + setup.contact}.</p>
    {setup.staff
      ? <AcceptStaffInvitation accept={accept} />
      : <button type="button" onClick={() => accept()}>Accept invitation</button>}
    <Help />
  </main>;
}

type RecoveryProps = {
  contact: string;
  heading: React.RefObject<HTMLHeadingElement | null>;
  retirementUnconfirmed: boolean;
  recover(): Promise<void>;
};

function ActivationRecovery({ contact, heading, retirementUnconfirmed, recover }: RecoveryProps) {
  return <main className={styles.entry}>
    <h1 ref={heading} tabIndex={-1} aria-describedby="recovery">We couldn’t confirm setup</h1>
    <p id="recovery">Sign in again with your work email. Don’t accept the invitation again. If sign-in fails, ask your {contact} for help. Don’t share the link or a sign-in code.</p>
    {retirementUnconfirmed && <p role="status">Sign-out unconfirmed. Try again or contact support.</p>}
    <button onClick={recover}>Sign in again</button>
    <Help />
  </main>;
}

function InitialActivation({ staff = false }: { staff?: boolean }) {
  const setup = staff ? memberSetup : adminSetup;
  const { offer, name, heading, state, setState, activate, recover } = useActivation(setup);
  if (!offer) {
    if (state === 'provider') return <EntryFailure reason="provider" startSignIn={() => window.location.reload()} />;
    return <EntryFailure reason="invitation" startSignIn={() => window.location.replace('/sign-in')} />;
  }
  if (restartableFailure(state)) {
    return <EntryFailure reason={state} startSignIn={() => {
      if (staff && state === 'invitation') window.location.replace('/sign-in');
      else setState('ready');
    }} />;
  }
  if (state === 'return') return <SignIn hint={offer.tenant} />;
  if (state === 'signin') return <Authenticator tenant={offer.tenant} complete={(token, reason) => reason ? setState(reason) : void activate(token)} />;
  if (state === 'confirm') {
    return <ConfirmInvitation setup={setup} name={name} heading={heading}
      accept={displayName => void activate(undefined, displayName)} />;
  }
  if (state === 'uncertain' || state === 'retire') {
    return <ActivationRecovery contact={setup.contact} heading={heading} retirementUnconfirmed={state === 'retire'}
      recover={recover} />;
  }
  return <main className={styles.entry}>
    <h1 ref={heading} tabIndex={-1}>{setup.heading}</h1>
    <p>Use the invited work email. Set up your authenticator app or use your existing authenticator to continue.</p>
    <Help />
    <button type="button" disabled={state === 'busy'} onClick={() => setState('signin')}>Verify work email</button>
    <p role="status">{state === 'busy' ? 'Verifying access…' : ''}</p>
  </main>;
}

export { InitialActivation, SignIn };
