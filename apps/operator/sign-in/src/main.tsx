import '@fontsource-variable/inter';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { SignIn, SignOut } from './OperatorAccess';
import styles from './OperatorAccess.module.css';

const mount = document.getElementById('root');
if (!mount) throw new Error('Missing operator sign-in mount');
const root = createRoot(mount);
const page = new AbortController();
const logout = location.pathname === '/internal/sign-in/logout';
if (logout) document.title = 'Operator sign-out | Principle staging';

root.render(
  <main className={styles.panel}>
    <header>
      <span>Principle</span>
      <strong>Staging · Synthetic invitations only</strong>
    </header>
    {logout ? <SignOut page={page.signal} /> : <SignIn page={page.signal} />}
  </main>,
);

// A restored tab needs the current IAP binding, never a previous challenge.
window.addEventListener('pagehide', () => {
  page.abort();
  root.unmount();
});
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload();
});
