import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { EntryFailure } from '../../../apps/web/src/EntryFailure';

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function renderFailure(reason: string) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  const start = vi.fn();
  const show = (value: string) => act(() => {
    root.render(<EntryFailure reason={value} startSignIn={start} />);
  });
  show(reason);
  return { mount, start, show, close: () => act(() => root.unmount()) };
}

it.each([
  ['enrollment', 'authenticator'],
  ['provider', 'try again'],
  ['session', 'session ended'],
  ['unverified', 'verify access'],
])('offers a fresh sign-in and support after %s failure', (reason, copy) => {
  const { mount, start, close } = renderFailure(reason);
  expect(mount.textContent?.toLowerCase()).toContain(copy);
  expect(mount.textContent).toContain('support');
  expect(document.activeElement).toBe(mount.querySelector('h1'));
  expect(start).not.toHaveBeenCalled();
  const button = mount.querySelector('button')!;
  expect(button.textContent).toBe('Back to sign-in');
  expect(button.type).toBe('button');
  act(() => button.click());
  expect(start.mock.calls).toEqual([[]]);
  close();
});

it('keeps unknown and sensitive failures indistinguishable and never reflects the reason', () => {
  const { mount, show, start, close } = renderFailure('unverified');
  const neutral = mount.textContent;
  for (const reason of ['suspended', 'removed', 'frozen', 'wrong-firm', 'person@example.invalid', 'https://example.invalid']) {
    mount.querySelector('button')!.focus();
    show(reason);
    expect(document.activeElement).toBe(mount.querySelector('h1'));
    expect(mount.textContent).toBe(neutral);
    expect(mount.innerHTML).not.toContain(reason);
    expect(mount.querySelector('a, form, input')).toBeNull();
  }
  expect(start).not.toHaveBeenCalled();
  close();
});

it('focuses the new failure with its current instruction even when the heading already has focus', () => {
  const { mount, show, close } = renderFailure('enrollment');
  const original = document.activeElement;
  show('session');
  const heading = mount.querySelector('h1')!;
  expect(heading).not.toBe(original);
  expect(document.activeElement).toBe(heading);
  expect(document.getElementById(heading.getAttribute('aria-describedby')!)?.textContent)
    .toBe('Sign in again to continue.');
  close();
});

it('gives invitation recipients a safe next step without using the link or reporting diagnostics', () => {
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  const diagnostic = vi.fn();
  const spies = (['log', 'warn', 'error', 'info', 'debug'] as const)
    .map(level => vi.spyOn(console, level).mockImplementation(diagnostic));
  const previous = window.location.href;
  try {
    window.history.replaceState(null, '', '/?invite=private-fixture#person@example.invalid');
    const { mount, start, close } = renderFailure('invitation');
    expect(mount.querySelector('h1')?.textContent).toBe('This invitation can’t be used');
    expect(mount.querySelector('p')?.textContent).toContain('ask your firm administrator for a new invitation');
    expect(mount.textContent).toContain('Principle onboarding contact');
    expect(mount.textContent).toContain('Don’t forward');
    expect(mount.innerHTML).not.toMatch(/private-fixture|person@example|expired|cancelled|canceled|already used|mismatch/i);
    expect(mount.querySelector('a, form, input')).toBeNull();
    expect(start).not.toHaveBeenCalled();
    act(() => mount.querySelector('button')!.click());
    expect(start.mock.calls).toEqual([[]]);
    expect(request).not.toHaveBeenCalled();
    expect(diagnostic).not.toHaveBeenCalled();
    close();
  } finally {
    spies.forEach(spy => spy.mockRestore());
    window.history.replaceState(null, '', previous);
  }
});

it('describes both invitation paths before sign-in and removes the contact on a new failure', () => {
  const { mount, show, close } = renderFailure('provider');
  show('invitation');
  const heading = mount.querySelector('h1')!;
  const [staff, contact] = mount.querySelectorAll('p');
  expect(document.activeElement).toBe(heading);
  expect(heading.getAttribute('aria-describedby')).toBe(`${staff.id} ${contact.id}`);
  expect(staff.nextElementSibling).toBe(contact);
  expect(contact.nextElementSibling).toBe(mount.querySelector('button'));
  show('session');
  expect(document.activeElement).toBe(mount.querySelector('h1'));
  expect(mount.querySelector('h1')!.getAttribute('aria-describedby')).toBe(mount.querySelector('p')!.id);
  expect(mount.textContent).not.toContain('Principle onboarding contact');
  close();
});
