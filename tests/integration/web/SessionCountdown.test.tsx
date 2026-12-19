import React, { act } from 'react';
import { view } from './dom';
import { describe, expect, it, vi } from 'vitest';
import { SessionCountdown } from '../../../apps/web/src/SessionCountdown';

const idle = { remainingMs: 60_000, deadline: 'idle' } as const;
const absolute = { remainingMs: 120_000, deadline: 'absolute' } as const;
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function setup() {
  const { root, mount: host, close } = view();
  vi.useFakeTimers();
  const stale = Promise.withResolvers<typeof idle>();
  const write = Promise.withResolvers<typeof absolute | null>();
  const fresh = Promise.withResolvers<typeof idle | null>();
  const source = {
    read: vi.fn().mockResolvedValueOnce(idle).mockReturnValueOnce(stale.promise).mockReturnValue(fresh.promise),
    continueSession: vi.fn(() => write.promise),
  };
  await act(async () => root.render(<SessionCountdown source={source} />));
  await tick(30_000);
  const initialReads = source.read.mock.calls.length;
  const button = () => host.querySelector('button');
  await act(async () => { button()!.click(); });
  return { source, initialReads, host, button, write, stale, fresh, close };
}

it('polls once after the initial read', async () => expect((await setup()).initialReads).toBe(2));
it('disables Continue during the write', async () => {
  expect((await setup()).button()?.getAttribute('aria-disabled')).toBe('true');
});

async function absoluteFirst() {
  const state = await setup();
  await act(async () => state.write.resolve(absolute));
  await act(async () => state.stale.resolve(idle));
  return state;
}

it('stale idle cannot restore Continue', async () => expect((await absoluteFirst()).button()).toBeNull());
it('absolute expiry retains sign-in guidance', async () => expect((await absoluteFirst()).host.textContent).toContain('Sign in again'));

describe.each(['null', 'timeout', 'rejected'])('uncertain Continue after %s', failure => {
  async function uncertain() {
    const state = await setup();
    if (failure === 'timeout') await tick(10_000);
    else await act(async () => failure === 'null' ? state.write.resolve(null) : state.write.reject(new Error('private')));
    await act(async () => state.stale.resolve(idle));
    return state;
  }
  async function recovered() {
    const state = await uncertain();
    await act(async () => state.fresh.resolve(idle));
    await act(async () => state.write.resolve(absolute));
    return state;
  }
  it('requests one fresh read', async () => expect((await uncertain()).source.read).toHaveBeenCalledTimes(3));
  it('withholds controls after stale idle', async () => expect((await uncertain()).button()).toBeNull());
  it('announces a pending check', async () => expect((await uncertain()).host.querySelector('[role=status]')?.textContent).toMatch(/^Checking session time/));
  it('restores Continue only after fresh idle', async () => expect((await recovered()).button()?.textContent).toBe('Continue session'));
  it('never retries the write', async () => expect((await recovered()).source.continueSession).toHaveBeenCalledTimes(1));
});

async function revoked() {
  const state = await setup();
  state.close();
  await act(async () => { state.write.resolve(absolute); state.stale.resolve(idle); });
  await tick(60_000);
  return state;
}

it('revocation clears the host', async () => expect((await revoked()).host.textContent).toBe(''));
it('revocation stops polling', async () => expect((await revoked()).source.read).toHaveBeenCalledTimes(2));
it('revocation prevents another write', async () => expect((await revoked()).source.continueSession).toHaveBeenCalledTimes(1));
