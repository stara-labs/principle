import React, { useEffect, useRef, useState, type FormEvent } from 'react';
import { loadOperator, requestChallenge, signIn, signOut, type Challenge, type Operator } from './authentication';
import styles from './OperatorAccess.module.css';

type AccessProps = { page: AbortSignal };
type Step =
  | { kind: 'loading' }
  | { kind: 'password'; operator: Operator }
  | { kind: 'code'; operator: Operator; challenge: Challenge }
  | { kind: 'failed' };

function StartOver() {
  return <a href="/internal/sign-in">Start over</a>;
}

function useSignIn(page: AbortSignal) {
  const [step, setStep] = useState<Step>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    loadOperator(page).then(
      operator => setStep({ kind: 'password', operator }),
      () => setStep({ kind: 'failed' }),
    );
  }, [page]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !field.current || (step.kind !== 'password' && step.kind !== 'code')) return;
    const value = field.current.value;
    field.current.value = '';
    setBusy(true);
    try {
      if (step.kind === 'password') {
        const challenge = await requestChallenge(page, step.operator, value);
        setStep({ kind: 'code', operator: step.operator, challenge });
        setBusy(false);
        return;
      }
      await signIn(page, step.operator, step.challenge, value);
      location.replace('/internal/onboarding');
    } catch {
      setStep({ kind: 'failed' });
      setBusy(false);
    }
  }

  return { step, field, busy, submit };
}

function SignIn({ page }: AccessProps) {
  const { step, field, busy, submit } = useSignIn(page);
  return <>
    <h1>Operator sign-in</h1>
    {step.kind === 'failed' && <>
      <p role="alert">We couldn’t confirm sign-in. Start over or contact your administrator.</p>
      <StartOver />
    </>}
    {(step.kind === 'password' || step.kind === 'code') && <>
      <p id="operator">{step.operator.email}</p>
      <form onSubmit={submit}>
        {step.kind === 'password' && <>
          <label htmlFor="password">Password</label>
          <input ref={field} id="password" type="password" autoComplete="current-password" aria-describedby="operator"
            required disabled={busy} />
          <button disabled={busy} type="submit">Continue</button>
        </>}
        {step.kind === 'code' && <>
          <label htmlFor="code">Authenticator code</label>
          <p id="instruction">Enter the six digits shown in your authenticator app.</p>
          <input ref={field} id="code" type="text" inputMode="numeric" autoComplete="one-time-code"
            pattern="[0-9]{6}" required disabled={busy} autoFocus aria-describedby="operator instruction" />
          <div className={styles.actions}>
            <button disabled={busy} type="submit">Sign in</button>
            {!busy && <StartOver />}
          </div>
        </>}
      </form>
    </>}
    <div role="status">
      {step.kind === 'loading' && 'Checking operator access…'}
      {busy && 'Verifying…'}
    </div>
  </>;
}

function SignOut({ page }: AccessProps) {
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');

  async function confirm() {
    if (state === 'busy') return;
    setState('busy');
    try {
      await signOut(page);
      location.replace('/internal/sign-in');
    } catch {
      setState('failed');
    }
  }

  return <>
    <h1>Sign out of the operator panel?</h1>
    <p>This ends your operator session. Your Google account stays signed in.</p>
    <div className={styles.actions}>
      <button type="button" disabled={state === 'busy'} onClick={confirm}>Sign out</button>
      {state === 'idle' && <a href="/internal/onboarding">Cancel</a>}
    </div>
    <div role="status">{state === 'busy' && 'Signing out…'}</div>
    {state === 'failed' && <>
      <p role="alert">We couldn’t confirm sign-out. Your session may still be active.</p>
      <a href="/internal/sign-in">Return to sign-in</a>
    </>}
  </>;
}

export { SignIn, SignOut };
