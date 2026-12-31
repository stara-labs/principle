import { Organization } from './Organization';
import { InitialActivation, SignIn } from './InitialActivation';
import { Invitations } from './Invitations';
import React, { useState } from 'react';
import theme from './Theme.module.css';
import styles from './EntryFailure.module.css';

function App() {
  return <>
    {window.location.hostname === 'staging.principle.tax' &&
      <strong className={theme.environment}>Staging</strong>}
    <Route />
  </>;
}

function Route() {
  const path = window.location.pathname;
  const [accessEnded, setAccessEnded] = useState(false);
  function leaveFirm() {
    window.history.replaceState(null, '', '/sign-in');
    setAccessEnded(true);
  }
  if (path === '/' || path === '/firm' || path === '/organization') {
    return <Organization onAccessEnded={leaveFirm} />;
  }
  if (path === '/sign-in' && document.getElementById('root')?.dataset.customer === 'disabled') {
    return <main className={styles.entry}><h1>Sign in</h1><p>Sign-in is unavailable on this site.</p></main>;
  }
  if (path === '/sign-in') return <SignIn accessEnded={accessEnded} />;
  if (path === '/join') return <InitialActivation staff />;
  if (path === '/activate') return <InitialActivation />;
  if (path === '/admin/invitations') return <Invitations onAccessEnded={leaveFirm} />;
  return <main>Page not found</main>;
}

export { App as default };
