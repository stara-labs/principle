import React, { useEffect, useRef, useState } from 'react';
import '@fontsource-variable/inter';
import styles from './SessionCountdown.module.css';

type Snapshot = Awaited<ReturnType<typeof import('../../api/src/request-guard').sessionTime>>;
type Source = Readonly<{ unavailable?(): void; read(): Promise<Snapshot>; continueSession(): Promise<Snapshot> }>;
const warningMs = 5 * 60_000;
const messages = {
  quiet: '',
  idle: 'Your session will end soon due to inactivity. Continue session to stay signed in.',
  absolute: 'Your session is approaching its limit. Sign in again when it ends.',
  continued: 'Session continued.',
  checking: 'Checking session time. Continue session is unavailable.',
  unavailable: 'We couldn’t verify your session. Sign in again to continue.',
  pending: 'Continuing session…',
};
type View = { state: keyof typeof messages; seconds?: number };

// React removes the action when it stops being safe. Preserve the keyboard
// position only when that action owns focus, without interrupting other work.
function keepPosition(button: HTMLButtonElement | null) {
  if (!button) return;
  return () => {
    if (document.activeElement === button) button.parentElement?.focus({ preventScroll: true });
  };
}

// One stable source per session. Unmount on invalidation or session change.
// Only the server can renew or authorize.
function SessionCountdown({ source }: { source: Source }) {
  const [view, setView] = useState<View>({ state: 'quiet' });
  const resume = useRef<() => void>(() => {});

  useEffect(() => {
    let generation = 0;
    let busy = false;
    let writing = false;
    let timeout: number;
    let snapshot: Snapshot = null;
    let sampled = 0;
    let confirmedUntil = 0;
    const origin = Date.now();
    const start = performance.now();
    const now = () => Math.max(Date.now() - origin, performance.now() - start);
    const remaining = () => snapshot ? snapshot.remainingMs - (now() - sampled) : 0;

    function display() {
      if (!snapshot || writing) return;
      const left = remaining();
      if (left <= 0) {
        // A poll sent before local expiry cannot restore the control.
        snapshot = null;
        setView({ state: 'checking' });
        void request(false);
        return;
      }
      const state = left <= warningMs ? snapshot.deadline
        : now() < confirmedUntil ? 'continued' : 'quiet';
      setView({ state, seconds: Math.ceil(left / 1000) });
    }

    async function request(write: boolean) {
      const id = ++generation;
      busy = true;
      writing = write;
      const sent = now();
      window.clearTimeout(timeout);
      if (write) setView({ state: 'pending' });
      const result = await Promise.race([
        Promise.resolve().then(() => write ? source.continueSession() : source.read()).catch(() => null),
        new Promise<null>(resolve => { timeout = window.setTimeout(() => resolve(null), 10_000); }),
      ]);
      if (id !== generation) return;
      window.clearTimeout(timeout);
      busy = writing = false;
      if (!result || !Number.isInteger(result.remainingMs) || result.remainingMs > 3_600_000
        || result.remainingMs <= now() - sent || !['idle', 'absolute'].includes(result.deadline)) {
        snapshot = null;
        setView({ state: write ? 'checking' : 'unavailable' });
        if (write) void request(false);
        else source.unavailable?.();
        return;
      }
      // Count transport time against the display, never add it to server time.
      sampled = sent;
      snapshot = result;
      if (write) confirmedUntil = now() + 5000;
      display();
    }

    resume.current = () => {
      if (writing || snapshot?.deadline !== 'idle' || remaining() > warningMs) return;
      if (remaining() <= 0) return display();
      void request(true);
    };
    void request(false);
    const tick = window.setInterval(display, 1000);
    const poll = window.setInterval(() => { if (!busy) void request(false); }, 30_000);
    return () => {
      generation++;
      window.clearTimeout(timeout);
      window.clearInterval(tick);
      window.clearInterval(poll);
      resume.current = () => {};
    };
  }, [source]);

  const { state, seconds } = view;
  return (
    <div className={styles.notice} role="group" aria-label="Session" tabIndex={-1}>
      <div role="status" aria-atomic="true">{messages[state]}</div>
      {seconds !== undefined && state !== 'quiet' && state !== 'continued' && (
        <span role="timer" aria-live="off">
          Time remaining: {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
        </span>
      )}
      {(state === 'idle' || state === 'pending') && (
        <button ref={keepPosition} type="button" aria-disabled={state === 'pending'}
          onClick={() => { if (state === 'idle') resume.current(); }}>
          Continue session
        </button>
      )}
    </div>
  );
}

export { SessionCountdown };
