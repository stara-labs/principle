import React, { type ReactNode } from 'react';
import styles from './ShellPreview.module.css';

export default function ShellPreview({ audience, children }: {
  audience: 'cpa' | 'client';
  children?: ReactNode;
}) {
  const cpa = audience === 'cpa';

  return (
    <div className={styles.shell}>
      <a className={styles.skip} href="#workspace">Skip to workspace</a>
      <nav aria-label="Workspace navigation" className={styles.navigation}>
        <p className={styles.brand}>Principle</p>
        <a href={cpa ? '/preview/cpa' : '/preview/client'} aria-current="page">Home</a>
      </nav>
      <main id="workspace" tabIndex={-1} className={styles.workspace}>
        <p className={styles.label}>Synthetic preview</p>
        <h1>{cpa ? 'CPA workspace' : 'Client workspace'}</h1>
        {cpa ? children : (
          <section aria-labelledby="return-title">
            <h2 id="return-title">Sample return</h2>
            <p>Example status: Waiting for review</p>
          </section>
        )}
      </main>
      <aside aria-labelledby="context-title" className={styles.context}>
        <h2 id="context-title">{cpa ? 'Record context' : 'What happens next'}</h2>
        <p>{cpa
          ? 'This record comes from the synthetic staging dataset.'
          : 'In this example, the firm reviews the return before requesting any follow-up.'}</p>
      </aside>
    </div>
  );
}
