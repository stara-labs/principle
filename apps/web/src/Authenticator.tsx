import React, { useLayoutEffect, useRef, useState } from 'react';
import styles from './EntryFailure.module.css';

type Challenge = { enrollment: string; pending: string };
type Setup = { secret: string; session: string; token: string };
type Step = Challenge | Setup;

class Rejected extends Error {}

async function google(key: string, operation: string, input: object) {
  const response = await fetch('https://identitytoolkit.googleapis.com/' + operation + '?key=' + encodeURIComponent(key), {
    method: 'POST', redirect: 'error', referrerPolicy: 'strict-origin', cache: 'no-store', credentials: 'omit',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(input), signal: AbortSignal.timeout(12000),
  });
  if (response.status === 400 || response.status === 401) throw new Rejected();
  if (!response.ok) throw new Error('Sign-in unavailable');
  return response.json();
}

function required(value: unknown) {
  if (typeof value !== 'string' || !value) throw new Error('Incomplete sign-in');
  return value;
}

function Authenticator({ tenant, complete, returning }: { returning?: boolean; tenant: string; complete(token: string | null, reason?: 'access' | 'provider' | 'enrollment'): void }) {
  const [step, setStep] = useState<Step>();
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(false);
  const api = useRef('');
  const heading = useRef<HTMLHeadingElement>(null);
  const active = useRef(false);
  const setup = step && 'secret' in step;
  useLayoutEffect(() => {
    heading.current?.focus();
  }, [step]);
  useLayoutEffect(() => {
    const clear = () => { setStep(undefined); api.current = ''; };
    window.addEventListener('pagehide', clear);
    return () => window.removeEventListener('pagehide', clear);
  }, []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current) return;
    active.current = true;
    setBusy(true);
    const data = new FormData(event.currentTarget);
    event.currentTarget.reset();
    let enrolling = setup;
    try {
      if (!step) {
        const response = await fetch('/api/initial/provider', {
          cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) throw new Error('Unavailable');
        api.current = required((await response.json()).key);
        const result = await google(api.current, 'v1/accounts:signInWithPassword', {
          tenantId: tenant, email: data.get('email'), password: data.get('password'), returnSecureToken: true,
        });
        if (result.mfaPendingCredential) {
          const factors = result.mfaInfo?.filter((item: { totpInfo?: object }) => item.totpInfo);
          if (factors?.length !== 1) return complete(null, 'access');
          setStep({ pending: required(result.mfaPendingCredential), enrollment: required(factors[0].mfaEnrollmentId) });
        } else {
          // A password-only token may start enrollment. Never send it to Principle.
          if (retry || returning) return complete(null, 'access');
          enrolling = true;
          const token = required(result.idToken);
          const { totpSessionInfo } = await google(api.current, 'v2/accounts/mfaEnrollment:start',
            { idToken: token, tenantId: tenant, totpEnrollmentInfo: {} });
          setStep({ token, session: required(totpSessionInfo.sessionInfo), secret: required(totpSessionInfo.sharedSecretKey) });
        }
      } else if ('secret' in step) {
        await google(api.current, 'v2/accounts/mfaEnrollment:finalize', {
          idToken: step.token, tenantId: tenant,
          totpVerificationInfo: { sessionInfo: step.session, verificationCode: data.get('code') },
        });
        setRetry(true);
        setStep(undefined);
      } else {
        const login = await google(api.current, 'v2/accounts/mfaSignIn:finalize', {
          tenantId: tenant, mfaPendingCredential: step.pending, mfaEnrollmentId: step.enrollment,
          totpVerificationInfo: { verificationCode: data.get('code') },
        });
        complete(required(login.idToken));
      }
    } catch (error) {
      complete(null, error instanceof Rejected ? (enrolling ? 'enrollment' : 'access') : 'provider');
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return <main className={styles.entry}>
    <h1 aria-describedby={!step ? (returning ? 'signin-instruction rotation' : 'signin-instruction') : undefined} tabIndex={-1} ref={heading}>{setup ? 'Set up your authenticator' : step ? 'Enter your authenticator code' : 'Sign in with your work email'}</h1>
    {!step && <p id="signin-instruction">{retry ? 'Authenticator added. Sign in again and use a new code.' :
      'Use the verified account from your invitation. If you need help, contact your Principle onboarding contact.'}</p>}
    {setup && <p>Enter this setup key in your authenticator app. Never share it. <code>{step.secret}</code></p>}
    {returning && <p id="rotation">Signing in again will end your previous sessions for this firm.</p>}
    <form onSubmit={submit} key={step ? 'challenge' : 'credentials'} method="post">
      {step ? <label>Six-digit code<input name="code" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" required /></label> :
        <><label>Work email<input type="email" name="email" autoComplete="username" required /></label>
          <label>Password<input type="password" name="password" autoComplete="current-password" required /></label></>}
      <button disabled={busy}>{step ? 'Verify code' : 'Sign in'}</button>
    </form>
    <p role="status">{busy ? 'Checking your account…' : ''}</p>
  </main>;
}

export { Authenticator };
