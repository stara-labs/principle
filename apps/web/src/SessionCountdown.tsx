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

// Advance even if the wall clock is adjusted or the tab has slept.
function elapsedClock() {
  const origin = Date.now();
  const start = performance.now();
  return () => Math.max(Date.now() - origin, performance.now() - start);
}

function usable(result: Snapshot, elapsedMs: number): result is NonNullable<Snapshot> {
  return !!result && Number.isInteger(result.remainingMs) && result.remainingMs <= 3_600_000
    && result.remainingMs > elapsedMs && ['idle', 'absolute'].includes(result.deadline);
}

function countdownView(deadline: NonNullable<Snapshot>['deadline'], leftMs: number, continued: boolean): View {
  if (leftMs <= 0) return { state: 'checking' };
  const seconds = Math.ceil(leftMs / 1000);
  if (leftMs <= warningMs) return { state: deadline, seconds };
  return { state: continued ? 'continued' : 'quiet', seconds };
}

// Keep polling, continuation and cleanup under one generation. An older
// read must never restore a button superseded by a continuation or expiry.
function watchSession(source: Source, setView: (view: View) => void, resume: React.RefObject<() => void>) {
  let generation = 0;
  let pending: 'read' | 'continue' | undefined;
  let timeout: number;
  let snapshot: Snapshot = null;
  let sampledMs = 0;
  let confirmedUntilMs = 0;
  const now = elapsedClock();
  const remainingMs = () => snapshot ? snapshot.remainingMs - (now() - sampledMs) : 0;

  function display() {
    if (!snapshot || pending === 'continue') return;
    const view = countdownView(snapshot.deadline, remainingMs(), now() < confirmedUntilMs);
    if (view.state === 'checking') snapshot = null;
    setView(view);
    if (!snapshot) void request('read');
  }

  async function request(action: 'read' | 'continue') {
    const id = ++generation;
    pending = action;
    const write = action === 'continue';
    const sentMs = now();
    window.clearTimeout(timeout);
    if (write) setView({ state: 'pending' });
    const result = await Promise.race([
      Promise.resolve().then(() => write ? source.continueSession() : source.read()).catch(() => null),
      new Promise<null>(resolve => { timeout = window.setTimeout(() => resolve(null), 10_000); }),
    ]);
    if (id !== generation) return;
    window.clearTimeout(timeout);
    pending = undefined;
    if (!usable(result, now() - sentMs)) {
      snapshot = null;
      setView({ state: write ? 'checking' : 'unavailable' });
      if (write) void request('read');
      else source.unavailable?.();
      return;
    }
    // Count transport time against the display, never add it to server time.
    sampledMs = sentMs;
    snapshot = result;
    if (write) confirmedUntilMs = now() + 5000;
    display();
  }

  resume.current = () => {
    if (pending === 'continue' || snapshot?.deadline !== 'idle' || remainingMs() > warningMs) return;
    if (remainingMs() <= 0) return display();
    void request('continue');
  };
  void request('read');
  const tick = window.setInterval(display, 1000);
  const poll = window.setInterval(() => { if (!pending) void request('read'); }, 30_000);
  return () => {
    generation++;
    window.clearTimeout(timeout);
    window.clearInterval(tick);
    window.clearInterval(poll);
    resume.current = () => {};
  };
}

// One stable source per session. Unmount on invalidation or session change.
// Only the server can renew or authorize.
function SessionCountdown({ source }: { source: Source }) {
  const [view, setView] = useState<View>({ state: 'quiet' });
  const resume = useRef<() => void>(() => {});
  useEffect(() => watchSession(source, setView, resume), [source]);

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
