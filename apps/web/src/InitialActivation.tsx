import React, { useLayoutEffect, useRef, useState } from 'react';
import { Help, retirePresentedSession } from './Organization';
import { EntryFailure } from './EntryFailure';
import styles from './EntryFailure.module.css';
import { Authenticator } from './Authenticator';

function SignIn({ hint }: { hint?: string }) {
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
    <h1 tabIndex={-1} ref={heading}>Return to your firm</h1>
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

function useOfferPage(state: ActivationState, proof: React.RefObject<string | null>) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    window.history.replaceState(null, '', '/activate');
    document.title = 'Administrator setup | Principle';
    heading.current?.focus();
  }, [state]);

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

function useActivation() {
  const [offer] = useState(readOffer);
  const [name, setName] = useState('');
  const proof = useRef<string | null>(null);
  const [state, setState] = useState<ActivationState>('ready');
  const heading = useOfferPage(state, proof);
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

  async function activate(resultToken?: string | null) {
    if (!offer || submitting.current) return;
    submitting.current = true;
    setState('busy');
    const confirming = state === 'confirm';
    try {
      const token = confirming ? proof.current : resultToken;
      proof.current = null;
      if (!token) return setState('enrollment');
      const result = await fetch(confirming ? '/api/initial/activation' : '/api/initial/verification', {
        method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(18000),
        body: JSON.stringify({ firm: offer.firm, invitation: offer.invitation, token }),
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

function InitialActivation() {
  const { offer, name, heading, state, setState, activate, recover } = useActivation();
  if (!offer) {
    if (state === 'provider') return <EntryFailure reason="provider" startSignIn={() => window.location.reload()} />;
    return <EntryFailure reason="invitation" startSignIn={() => {
      window.location.replace('/sign-in');
    }} />;
  }
  if (restartableFailure(state)) {
    return <EntryFailure reason={state} startSignIn={() => setState('ready')} />;
  }
  if (state === 'return') return <SignIn hint={offer.tenant} />;
  if (state === 'signin') return <Authenticator tenant={offer.tenant} complete={(token, reason) => reason ? setState(reason) : void activate(token)} />;
  if (state === 'confirm') {
    return <main className={styles.entry}>
      <h1 ref={heading} tabIndex={-1}>Join {name} as Organization Administrator?</h1>
      <p>This pilot uses synthetic data only. If this is not your firm, close this page and contact Principle.</p>
      <button type="button" onClick={() => activate()}>Accept invitation</button>
      <Help />
    </main>;
  }
  if (state === 'uncertain' || state === 'retire') {
    return <main className={styles.entry}><h1 ref={heading} tabIndex={-1} aria-describedby="recovery">We couldn’t confirm setup</h1>
      <p id="recovery">Sign in again with your work email. Don’t accept the invitation again. If sign-in fails, ask your Principle onboarding contact for help. Don’t share the link or a sign-in code.</p>
      {state === 'retire' && <p role="status">Sign-out unconfirmed. Try again or contact support.</p>}
      <button onClick={recover}>Sign in again</button>
      <Help />
    </main>;
  }
  return <main className={styles.entry}>
    <h1 ref={heading} tabIndex={-1}>Set up administrator access</h1>
    <p>Use the invited work email. Set up your authenticator app or use your existing authenticator to continue.</p>
    <Help />
    <button type="button" disabled={state === 'busy'} onClick={() => setState('signin')}>Verify work email</button>
    <p role="status">{state === 'busy' ? 'Verifying access…' : ''}</p>
  </main>;
}

export { InitialActivation, SignIn };
