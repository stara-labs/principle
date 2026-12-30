import React, { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { confirmSetup, loadOperator, SetupRejection, signIn, signOut, verifyPassword, type Operator, type PasswordStep } from './authentication';
import { SetupInstructions } from './SetupInstructions';
import styles from './OperatorAccess.module.css';

type AccessProps = { page: AbortSignal };
type Recovery = { message: string; link?: 'Return to sign-in' };
type Step =
  | { kind: 'loading' }
  | { kind: 'password'; operator: Operator; enrolled?: boolean }
  | (PasswordStep & { operator: Operator })
  | { kind: 'confirming' }
  | ({ kind: 'failed' } & Recovery);

const signInFailure = 'We couldn’t confirm sign-in. Start over or contact your administrator.';
const setupFailure = 'We couldn’t confirm setup. Start over to check your account. If you’re stuck, contact your administrator.';

const expiredSetup = 'Setup expired. Start over to check access or contact your administrator.';

const setupGuidance: Record<SetupRejection['reason'], Recovery> = {
  'invalid-code': {
    message: 'The setup code wasn’t accepted. Check your phone’s clock and start over. Use the newest setup key and a fresh six-digit code.',
  },
  expired: { message: expiredSetup },
  factor: {
    message: 'An authentication method is already registered. Stop setup and ask your administrator to check it.',
    link: 'Return to sign-in',
  },
  restricted: {
    message: 'This account can’t complete setup. Ask your administrator to check the account and its authenticator settings.',
    link: 'Return to sign-in',
  },
  throttled: {
    message: 'Too many setup attempts. Pause here and ask your administrator when you can continue.',
    link: 'Return to sign-in',
  },
  rejected: {
    message: 'Google rejected the setup request. Ask your administrator to check enrollment before trying again.',
    link: 'Return to sign-in',
  },
};

function setupRecovery(error: unknown): Recovery {
  return error instanceof SetupRejection ? setupGuidance[error.reason] : { message: setupFailure };
}

function SignInLink({ label = 'Start over' }: { label?: string }) {
  return <a href="/internal/sign-in">{label}</a>;
}

function useSignIn(page: AbortSignal) {
  const [step, setStep] = useState<Step>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    loadOperator(page).then(
      operator => setStep({ kind: 'password', operator }),
      () => setStep({ kind: 'failed', message: signInFailure }),
    );
  }, [page]);

  useEffect(() => {
    if (step.kind !== 'setup') return;
    const timer = setTimeout(() => {
      setStep({ kind: 'failed', message: expiredSetup });
    }, step.setup.expiresAtMs - Date.now());
    return () => clearTimeout(timer);
  }, [step]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !field.current || !('operator' in step)) return;
    const value = field.current.value;
    field.current.value = '';
    setBusy(true);
    try {
      const { operator } = step;
      if (step.kind === 'password') {
        const next = await verifyPassword(page, operator, value);
        setStep({ ...next, operator });
      } else if (step.kind === 'setup') {
        // Retire the visible key on submission. Never retry an uncertain enrollment.
        setStep({ kind: 'confirming' });
        await confirmSetup(page, operator, step.setup, value);
        const { email, apiKey, tenantId } = operator;
        setStep({ kind: 'password', operator: { email, apiKey, tenantId, directoryOnly: operator.directoryOnly, managed: operator.managed }, enrolled: true });
      } else {
        await signIn(page, operator, step.challenge, value);
        location.replace(operator.directoryOnly ? '/internal/operators' : '/internal/onboarding');
        return;
      }
    } catch (error) {
      const recovery = step.kind === 'setup' ? setupRecovery(error) : { message: signInFailure };
      setStep({ kind: 'failed', ...recovery });
    }
    setBusy(false);
  }

  return { step, field, busy, submit };
}

function codePrompt(step: PasswordStep) {
  if (step.kind === 'setup') {
    return {
      label: 'Setup code', button: 'Confirm setup',
      instruction: 'Enter the current six-digit code for this setup. Google will email you when setup is complete.',
    };
  }
  return {
    label: 'Authenticator code', button: 'Sign in',
    instruction: 'Enter the six digits shown in your authenticator app.',
  };
}

type Credentials = Extract<Step, { operator: Operator }>;
type FormProps = Omit<ReturnType<typeof useSignIn>, 'step'> & { step: Credentials };

function SignInForm({ step, field, busy, submit }: FormProps) {
  const prompt = step.kind === 'password' ? null : codePrompt(step);
  return <>
    <p id="operator">{step.operator.email}</p>
    {step.kind === 'setup' && <SetupInstructions email={step.operator.email} setupKey={step.setup.key} />}
    <form key={step.kind} onSubmit={submit} method="post">
      {step.kind === 'password' && <>
        <label htmlFor="password">Password</label>
        <input ref={field} id="password" type="password" autoComplete="current-password" aria-describedby="operator"
          required disabled={busy} autoFocus={step.enrolled} />
        <button disabled={busy} type="submit">Continue</button>
        {step.operator.managed && <a href="/internal/operators/forgot">Forgot your password?</a>}
      </>}
      {prompt && <>
        <label htmlFor="code">{prompt.label}</label>
        <p id="instruction">{prompt.instruction}</p>
        <input ref={field} id="code" type="text" inputMode="numeric" autoComplete="one-time-code"
          pattern="[0-9]{6}" required disabled={busy} autoFocus={step.kind === 'code'}
          aria-describedby="operator instruction" />
        <div className={styles.actions}>
          <button disabled={busy} type="submit">{prompt.button}</button>
          {!busy && <SignInLink />}
        </div>
      </>}
    </form>
  </>;
}

function signInStatus(step: Step, busy: boolean) {
  if (busy) return 'Verifying…';
  if (step.kind === 'loading') return 'Checking operator access…';
  if (step.kind === 'password' && step.enrolled) return 'Authenticator added. Sign in again with your password and a new code.';
  return '';
}

function SignIn({ page }: AccessProps) {
  const { step, ...form } = useSignIn(page);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    // At high zoom, jumping straight to the code field hides the setup instructions.
    if (step.kind === 'setup') heading.current?.focus();
  }, [step.kind]);
  return <>
    <h1 tabIndex={-1} ref={heading}>
      {step.kind === 'setup' ? 'Set up your authenticator' : 'Operator sign-in'}
    </h1>
    {step.kind === 'failed' && <>
      <p role="alert">{step.message}</p>
      <SignInLink label={step.link} />
    </>}
    {'operator' in step && <SignInForm step={step} {...form} />}
    <div role="status">{signInStatus(step, form.busy)}</div>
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
      {state === 'idle' && <a href={location.hash === '#operators' ? '/internal/operators' : '/internal/onboarding'}>Cancel</a>}
    </div>
    <div role="status">{state === 'busy' && 'Signing out…'}</div>
    {state === 'failed' && <>
      <p role="alert">We couldn’t confirm sign-out. Your session may still be active.</p>
      <a href="/internal/sign-in">Return to sign-in</a>
    </>}
  </>;
}

export { SignIn, SignOut };
