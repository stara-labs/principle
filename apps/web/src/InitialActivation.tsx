import React, { useLayoutEffect, useRef, useState } from 'react';
import { EntryFailure } from './EntryFailure';
import styles from './EntryFailure.module.css';

// The identity host supplies a verified sign-in flow. Its result is untrusted
// until the server verifies the signature, tenant, account and second factor.
declare global {
  interface Window {
    principleIdentity?: { startSignIn?(): void; signInWithAuthenticator(): Promise<string | null> };
  }
}

function InitialActivation() {
  const [offer] = useState(() => window.location.hash.slice(1).split('/'));
  const [name, setName] = useState('');
  const proof = useRef<string | null>(null);
  const [state, setState] = useState<'ready' | 'confirm' | 'busy' | 'enrollment' | 'provider' | 'invitation' | 'uncertain' | 'complete'>('ready');
  const heading = useRef<HTMLHeadingElement>(null);
  const submitting = useRef(false);
  useLayoutEffect(() => {
    window.history.replaceState(null, '', '/activate');
    document.title = 'Administrator setup | Principle';
    heading.current?.focus();
  }, [state]);

  useLayoutEffect(() => {
    const restart = () => window.location.reload();
    window.addEventListener('hashchange', restart);
    return () => window.removeEventListener('hashchange', restart);
  }, []);

  async function activate() {
    if (submitting.current) return;
    submitting.current = true;
    setState('busy');
    const confirming = state === 'confirm';
    try {
      if (!window.principleIdentity && !confirming) return setState('provider');
      const token = confirming ? proof.current : await window.principleIdentity?.signInWithAuthenticator();
      proof.current = null;
      if (!token) return setState('enrollment');
      const result = await fetch(confirming ? '/api/initial/activation' : '/api/initial/verification', {
        method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ firm: offer[0], invitation: offer[1], token }),
      });
      if (confirming) return setState(result.status === 204 ? 'complete' : 'uncertain');
      if (result.status !== 200) return setState('invitation');
      const data = await result.json();
      if (typeof data?.name !== 'string' || !data.name) return setState('invitation');
      proof.current = token;
      setName(data.name);
      setState('confirm');
    } catch {
      setState(confirming ? 'uncertain' : 'provider');
    } finally {
      submitting.current = false;
    }
  }

  if (offer.length !== 2 || !offer.every(id => /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))) {
    if (state === 'provider') return <EntryFailure reason="provider" startSignIn={() => window.location.reload()} />;
    return <EntryFailure reason="invitation" startSignIn={() => {
      if (window.principleIdentity?.startSignIn) window.principleIdentity.startSignIn();
      else setState('provider');
    }} />;
  }
  if (state === 'provider' || state === 'enrollment' || state === 'invitation') {
    return <EntryFailure reason={state} startSignIn={() => setState('ready')} />;
  }
  if (state === 'confirm') {
    return <main className={styles.entry}>
      <h1 ref={heading} tabIndex={-1}>Join {name} as Organization Administrator?</h1>
      <p>This pilot uses synthetic data only. If this is not your firm, close this page and contact Principle.</p>
      <button type="button" onClick={activate}>Accept invitation</button>
    </main>;
  }
  if (state === 'uncertain') {
    return <main className={styles.entry}><h1 ref={heading} tabIndex={-1}>We couldn’t confirm setup</h1>
      <p>Sign in again with your work email. Don’t accept the invitation again. If sign-in fails, ask your Principle onboarding contact for help. Don’t share the link or a sign-in code.</p></main>;
  }
  if (state === 'complete') {
    return <main className={styles.entry}><h1 ref={heading} tabIndex={-1}>Administrator setup complete</h1>
      <p>Your session has started. This pilot uses synthetic data only.</p></main>;
  }
  return <main className={styles.entry}>
    <h1 ref={heading} tabIndex={-1}>Set up administrator access</h1>
    <p>Use the invited work email. Set up your authenticator app or use your existing authenticator to continue.</p>
    <button type="button" disabled={state === 'busy'} onClick={activate}>Verify work email</button>
    <p role="status">{state === 'busy' ? 'Verifying access…' : ''}</p>
  </main>;
}

export { InitialActivation };
