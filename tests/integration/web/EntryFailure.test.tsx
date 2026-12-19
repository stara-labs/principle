import React, { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import EntryFailure from '../../../apps/web/private/EntryFailure';
import { view } from './dom';

function renderFailure(reason: string) {
  const { root, mount } = view();
  const start = vi.fn();
  const show = (value: string) => act(() => root.render(<EntryFailure reason={value} startSignIn={start} />));
  show(reason);
  return { mount, start, show, button: mount.querySelector('button')! };
}

describe.each([
  ['enrollment', 'authenticator'],
  ['provider', 'try again'],
  ['session', 'session ended'],
  ['unverified', 'verify access'],
])('%s failure', (reason, copy) => {
  const render = () => renderFailure(reason);
  it('explains recovery', () => expect(render().mount.textContent?.toLowerCase()).toContain(copy));
  it('offers support', () => expect(render().mount.textContent).toContain('support'));
  it('focuses the heading', () => {
    const { mount } = render();
    expect(document.activeElement).toBe(mount.querySelector('h1'));
  });
  it('waits for user action', () => expect(render().start).not.toHaveBeenCalled());
  it('names the action', () => expect(render().button.textContent).toBe('Back to sign-in'));
  it('uses a non-submit button', () => expect(render().button.type).toBe('button'));
  it('starts sign-in once without passing details', () => {
    const { button, start } = render();
    act(() => button.click());
    expect(start.mock.calls).toEqual([[]]);
  });
});

const reasons = [
  ['suspension', 'suspended'], ['removal', 'removed'], ['freeze', 'frozen'],
  ['wrong firm', 'wrong-firm'], ['address', 'person@example.invalid'], ['URL', 'https://example.invalid'],
];
describe.each(reasons)(
  'neutral response for %s', (_label, reason) => {
    function change() {
      const { mount, show, start, button } = renderFailure('unverified');
      const neutral = mount.textContent;
      for (const [, next] of reasons) {
        button.focus();
        show(next);
        if (next === reason) break;
      }
      return { mount, neutral, start };
    }
    it('moves focus to the heading', () => {
      const { mount } = change();
      expect(document.activeElement).toBe(mount.querySelector('h1'));
    });
    it('keeps the same message', () => {
      const { mount, neutral } = change();
      expect(mount.textContent).toBe(neutral);
    });
    it('does not reflect the reason', () => expect(change().mount.innerHTML.includes(reason)).toBe(false));
    it('has no link or data entry', () => expect(change().mount.querySelector('a, form, input')).toBeNull());
    it('does not sign in automatically', () => expect(change().start).not.toHaveBeenCalled());
  },
);

describe('session failure replaces focused enrollment guidance', () => {
  function change() {
    const { mount, show } = renderFailure('enrollment');
    const original = document.activeElement;
    show('session');
    return { heading: mount.querySelector('h1')!, original };
  }
  it('replaces the heading', () => {
    const { heading, original } = change();
    expect(heading).not.toBe(original);
  });
  it('moves focus', () => {
    const { heading } = change();
    expect(document.activeElement).toBe(heading);
  });
  it('associates the new instruction', () => {
    const { heading } = change();
    expect(document.getElementById(heading.getAttribute('aria-describedby')!)?.textContent).toBe('Sign in again to continue.');
  });
});

describe('invitation recovery', () => {
  function invite() {
    const request = vi.fn();
    const diagnostic = vi.fn();
    const { root, mount } = view();
    vi.stubGlobal('fetch', request);
    for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation(diagnostic);
    }
    window.history.replaceState(null, '', '/?invite=private-fixture#person@example.invalid');
    const start = vi.fn();
    act(() => root.render(<EntryFailure reason="invitation" startSignIn={start} />));
    return { mount, start, request, diagnostic };
  }
  function retry() {
    const state = invite();
    act(() => state.mount.querySelector('button')!.click());
    return state;
  }
  it('explains the failure', () => expect(invite().mount.querySelector('h1')?.textContent).toBe('This invitation can’t be used'));
  it('directs staff to their administrator', () => expect(invite().mount.querySelector('p')?.textContent).toContain('ask your firm administrator for a new invitation'));
  it('provides a first administrator contact', () => expect(invite().mount.textContent).toContain('Principle onboarding contact'));
  it('warns against forwarding', () => expect(invite().mount.textContent).toContain('Don’t forward'));
  it('hides private details', () => expect(invite().mount.innerHTML).not.toMatch(/private-fixture|person@example|expired|cancelled|canceled|already used|mismatch/i));
  it('has no links or form fields', () => expect(invite().mount.querySelector('a, form, input')).toBeNull());
  it('waits for consent', () => expect(invite().start).not.toHaveBeenCalled());
  it('starts sign-in once without arguments', () => expect(retry().start.mock.calls).toEqual([[]]));
  it('makes no request', () => expect(retry().request).not.toHaveBeenCalled());
  it('emits no diagnostic', () => expect(retry().diagnostic).not.toHaveBeenCalled());
});

describe('provider to invitation to session', () => {
  function invitation() {
    const { mount, show } = renderFailure('provider');
    show('invitation');
    const [staff, contact] = mount.querySelectorAll('p');
    return { heading: mount.querySelector('h1')!, staff, contact, mount, show };
  }
  function session() {
    const { mount, show } = invitation();
    show('session');
    return mount;
  }
  it('focuses the invitation heading', () => {
    const { heading } = invitation();
    expect(document.activeElement).toBe(heading);
  });
  it('describes both paths', () => {
    const { heading, staff, contact } = invitation();
    expect(heading.getAttribute('aria-describedby')).toBe(`${staff.id} ${contact.id}`);
  });
  it('places contact after staff instructions', () => {
    const { staff, contact } = invitation();
    expect(staff.nextElementSibling).toBe(contact);
  });
  it('places sign-in after contact', () => {
    const { mount, contact } = invitation();
    expect(contact.nextElementSibling).toBe(mount.querySelector('button'));
  });
  it('focuses the session heading', () => {
    const mount = session();
    expect(document.activeElement).toBe(mount.querySelector('h1'));
  });
  it('describes only the session instruction', () => {
    const mount = session();
    expect(mount.querySelector('h1')!.getAttribute('aria-describedby')).toBe(mount.querySelector('p')!.id);
  });
  it('clears the contact', () => expect(session().textContent).not.toContain('Principle onboarding contact'));
});
