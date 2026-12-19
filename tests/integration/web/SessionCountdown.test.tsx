import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionCountdown } from '../../../apps/web/src/SessionCountdown';

const idle = { remainingMs: 60_000, deadline: 'idle' } as const;
const absolute = { remainingMs: 120_000, deadline: 'absolute' } as const;
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function setup() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const stale = Promise.withResolvers<typeof idle>();
  const write = Promise.withResolvers<typeof absolute | null>();
  const fresh = Promise.withResolvers<typeof idle | null>();
  const source = {
    read: vi.fn().mockResolvedValueOnce(idle).mockReturnValueOnce(stale.promise).mockReturnValue(fresh.promise),
    continueSession: vi.fn(() => write.promise),
  };
  await act(async () => root.render(<SessionCountdown source={source} />));
  await tick(30_000);
  expect(source.read).toHaveBeenCalledTimes(2);
  const button = () => host.querySelector('button');
  await act(async () => { button()!.click(); });
  expect(button()?.getAttribute('aria-disabled')).toBe('true');
  return { source, host, button, write, stale, fresh, close: () => act(() => root.unmount()) };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it('discards the idle poll after the hard limit takes precedence', async () => {
  const { host, button, write, stale, close } = await setup();
  await act(async () => write.resolve(absolute));
  await act(async () => stale.resolve(idle));
  expect(button()).toBeNull();
  expect(host.textContent).toContain('Sign in again');
  close();
});

it.each(['null', 'timeout', 'rejected'])('requires a new read after %s and never retries Continue', async failure => {
  const { source, host, button, write, stale, fresh, close } = await setup();
  if (failure === 'timeout') await tick(10_000);
  else await act(async () => failure === 'null' ? write.resolve(null) : write.reject(new Error('private')));
  await act(async () => stale.resolve(idle));
  expect(source.read).toHaveBeenCalledTimes(3);
  expect(button()).toBeNull();
  expect(host.querySelector('[role=status]')?.textContent).toMatch(/^Checking session time/);
  await act(async () => fresh.resolve(idle));
  await act(async () => write.resolve(absolute));
  expect(button()?.textContent).toBe('Continue session');
  expect(source.continueSession).toHaveBeenCalledTimes(1);
  close();
});

it('cannot restore controls after the host unmounts on revocation', async () => {
  const { host, source, write, stale, close } = await setup();
  close();
  await act(async () => { write.resolve(absolute); stale.resolve(idle); });
  await tick(60_000);
  expect(host.textContent).toBe('');
  expect(source.read).toHaveBeenCalledTimes(2);
  expect(source.continueSession).toHaveBeenCalledTimes(1);
});
