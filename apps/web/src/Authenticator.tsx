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

type AuthenticatorProps = {
  returning?: boolean;
  tenant: string;
  complete(token: string | null, reason?: 'access' | 'provider' | 'enrollment'): void;
};

async function providerKey() {
  const response = await fetch('/api/initial/provider', {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Unavailable');
  return required((await response.json()).key);
}

function challenge(pending: unknown, info?: { totpInfo?: object; mfaEnrollmentId?: string }[]): Challenge | null {
  const factors = info?.filter(item => item.totpInfo);
  if (factors?.length !== 1) return null;
  return { pending: required(pending), enrollment: required(factors[0].mfaEnrollmentId) };
}

async function enroll(api: string, tenant: string, token: string): Promise<Setup> {
  const { totpSessionInfo } = await google(api, 'v2/accounts/mfaEnrollment:start',
    { idToken: token, tenantId: tenant, totpEnrollmentInfo: {} });
  return { token, session: required(totpSessionInfo.sessionInfo), secret: required(totpSessionInfo.sharedSecretKey) };
}

function useAuthenticator({ tenant, complete, returning }: AuthenticatorProps) {
  const [step, setStep] = useState<Step>();
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(false);
  const api = useRef('');
  const active = useRef(false);
  const allowEnrollment = !retry && !returning;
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
    let enrolling = step && 'secret' in step;
    try {
      if (!step) {
        api.current = await providerKey();
        const result = await google(api.current, 'v1/accounts:signInWithPassword', {
          tenantId: tenant, email: data.get('email'), password: data.get('password'), returnSecureToken: true,
        });
        if (result.mfaPendingCredential) {
          const next = challenge(result.mfaPendingCredential, result.mfaInfo);
          if (!next) return complete(null, 'access');
          setStep(next);
        } else {
          // A password-only token may start enrollment. Never send it to Principle.
          if (!allowEnrollment) return complete(null, 'access');
          enrolling = true;
          setStep(await enroll(api.current, tenant, required(result.idToken)));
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
      const rejection = enrolling ? 'enrollment' : 'access';
      complete(null, error instanceof Rejected ? rejection : 'provider');
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return { step, retry, busy, submit };
}

function titleFor(step?: Step) {
  if (!step) return 'Sign in with your work email';
  return 'secret' in step ? 'Set up your authenticator' : 'Enter your authenticator code';
}

function Authenticator(props: AuthenticatorProps) {
  const { returning } = props;
  const { step, retry, busy, submit } = useAuthenticator(props);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, [step]);

  const setup = step && 'secret' in step;
  const describedBy = returning ? 'signin-instruction rotation' : 'signin-instruction';
  return <main className={styles.entry}>
    <h1 aria-describedby={step ? undefined : describedBy} tabIndex={-1} ref={heading}>{titleFor(step)}</h1>
    {!step && <p id="signin-instruction">{retry ? 'Authenticator added. Sign in again and use a new code.' :
      'Use the verified account from your invitation. For help, ask an authorized firm administrator. If you’re locked out as an administrator, contact your Principle onboarding contact.'}</p>}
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
