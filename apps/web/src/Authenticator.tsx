import React, { useLayoutEffect, useRef, useState } from 'react';
import styles from './EntryFailure.module.css';

type Challenge = { enrollment: string; pending: string };
type Setup = { secret: string; session: string; token: string };
type Step = Challenge | Setup;

class Rejected extends Error {}

function failureReason(error: unknown, enrolling: boolean | undefined) {
  if (!(error instanceof Rejected)) return 'provider';
  return enrolling ? 'enrollment' : 'access';
}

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
  reauthorize?: 'suspend' | 'reactivate' | 'remove';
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

function useProvider(tenant: string, onHide: () => void) {
  const api = useRef('');
  const present = useRef(false);
  useLayoutEffect(() => {
    present.current = true;
    const clear = () => {
      present.current = false;
      onHide();
      api.current = '';
    };
    window.addEventListener('pagehide', clear);
    return () => {
      present.current = false;
      window.removeEventListener('pagehide', clear);
    };
  }, []);

  async function signIn(data: FormData) {
    api.current = await providerKey();
    // A cancelled verification must not send credentials after the key arrives.
    if (!present.current) return;
    return google(api.current, 'v1/accounts:signInWithPassword', {
      tenantId: tenant, email: data.get('email'), password: data.get('password'), returnSecureToken: true,
    });
  }

  return { api, signIn };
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

function useAuthenticator({ tenant, complete, returning, reauthorize }: AuthenticatorProps) {
  const [step, setStep] = useState<Step>();
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(false);
  const { api, signIn } = useProvider(tenant, () => setStep(undefined));
  const active = useRef(false);
  // Only initial sign-in can enroll a factor, never a reauthorization.
  const allowEnrollment = !retry && !returning && !reauthorize;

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
        const result = await signIn(data);
        if (result === undefined) return;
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
      complete(null, failureReason(error, enrolling));
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return { step, retry, busy, submit };
}

function promptFor(step: Step | undefined, retry: boolean, reauthorize: AuthenticatorProps['reauthorize']) {
  if (step) return { title: 'secret' in step ? 'Set up your authenticator' : 'Enter your authenticator code' };
  if (reauthorize) return {
    title: 'Verify your administrator account',
    instruction: 'Use your own work email and password, then your authenticator code.',
  };
  return {
    title: 'Sign in with your work email',
    instruction: retry ? 'Authenticator added. Sign in again and use a new code.' :
      'Use the verified account from your invitation. For help, ask an authorized firm administrator. If you’re locked out as an administrator, contact your Principle onboarding contact.',
  };
}

type VerificationProps = {
  step: Step | undefined;
  busy: boolean;
  reauthorize: AuthenticatorProps['reauthorize'];
  submit(event: React.FormEvent<HTMLFormElement>): Promise<void>;
};

function verificationFields(step: Step | undefined, reauthorize: VerificationProps['reauthorize']) {
  if (!step) {
    return {
      key: 'credentials',
      label: reauthorize ? 'Verify identity' : 'Sign in',
      className: undefined,
      fields: <>
        <label>Work email<input type="email" name="email" autoComplete="username" required /></label>
        <label>Password<input type="password" name="password" autoComplete="current-password" required /></label>
      </>,
    };
  }
  const destructive = reauthorize === 'remove' || reauthorize === 'suspend';
  return {
    key: 'challenge',
    label: reauthorize ? 'Verify and ' + reauthorize : 'Verify code',
    className: destructive ? styles.destructive : undefined,
    fields: <label>Six-digit code<input name="code" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" required /></label>,
  };
}

function VerificationForm({ step, submit, reauthorize, busy }: VerificationProps) {
  const { key, fields, label, className } = verificationFields(step, reauthorize);
  return <form onSubmit={submit} key={key} method="post">
    {fields}
    <button disabled={busy} className={className}>{label}</button>
  </form>;
}

function Authenticator(props: AuthenticatorProps) {
  const { returning, reauthorize } = props;
  const { step, retry, busy, submit } = useAuthenticator(props);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, [step]);

  const { Container, Heading, className } = reauthorize
    ? { Container: 'div', Heading: 'h3', className: styles.verification } as const
    : { Container: 'main', Heading: 'h1', className: styles.entry } as const;
  const setup = step && 'secret' in step;
  const { title, instruction } = promptFor(step, retry, reauthorize);
  const showRotation = returning && !reauthorize;
  const describedBy = showRotation ? 'signin-instruction rotation' : 'signin-instruction';
  return <Container className={className}>
    <Heading aria-describedby={step ? undefined : describedBy}
      tabIndex={-1} ref={heading}>{title}</Heading>
    {!step && <p id="signin-instruction">{instruction}</p>}
    {setup && <p>Enter this setup key in your authenticator app. Never share it. <code>{step.secret}</code></p>}
    {showRotation && <p id="rotation">Signing in again will end your previous sessions for this firm.</p>}
    <VerificationForm step={step} submit={submit} busy={busy} reauthorize={reauthorize} />
    <p role="status">{busy ? 'Checking your account…' : ''}</p>
  </Container>;
}

export { Authenticator };
