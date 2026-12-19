import React, { useEffect, useId, useRef } from 'react';
import '@fontsource-variable/inter';
import styles from './EntryFailure.module.css';

function message(reason: string) {
  switch (reason) {
    case 'invitation':
      return ['This invitation can’t be used',
        'If this was meant for you, ask your firm administrator for a new invitation.'];
    case 'enrollment':
      return ['Authenticator setup didn’t finish', 'Sign in again to restart setup with your authenticator app.'];
    case 'provider':
      return ['Sign-in is temporarily unavailable', 'Wait a moment, then try again.'];
    case 'session':
      return ['Your session ended', 'Sign in again to continue.'];
    default:
      return ['We couldn’t verify access', 'Sign in again with the work email you were invited to use.'];
  }
}

// Only render after access has been denied. The host owns session disposal and fresh sign-in.
function EntryFailure({ reason, startSignIn }: { reason: string; startSignIn: () => void }) {
  const instructionId = useId();
  const contactId = useId();
  const invitation = reason === 'invitation';
  const description = invitation ? `${instructionId} ${contactId}` : instructionId;
  const heading = useRef<HTMLHeadingElement>(null);
  const [title, instruction] = message(reason);
  useEffect(() => { heading.current?.focus(); }, [reason]);

  return (
    <main className={styles.entry}>
      <h1 key={title} tabIndex={-1} ref={heading} aria-describedby={description}>{title}</h1>
      <p id={instructionId}>{instruction}</p>
      {invitation && (
        <p id={contactId}>If you’re setting up your firm, ask your Principle onboarding contact for help. Don’t forward the link or share a sign-in code.</p>
      )}
      <button type="button" onClick={() => startSignIn()}>Back to sign-in</button>
      {!invitation && (
        <p>If you still need help, ask your onboarding contact or firm support. Never share a sign-in code.</p>
      )}
    </main>
  );
}

export { EntryFailure };
