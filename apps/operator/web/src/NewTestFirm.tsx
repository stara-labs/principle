import React, { useId, useRef, useState } from 'react';
import styles from './OperatorPanel.module.css';

type Props = { busy: boolean; prepare(label: string): void };

function administratorAddress(label: string) {
  return 'test-admin.' + label.toLowerCase().replaceAll(' ', '-') + '@example.test';
}

function NewTestFirm({ busy, prepare }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const hint = useId();
  const [label, setLabel] = useState('');
  const valid = /^[A-Za-z0-9]+( [A-Za-z0-9]+)*$/.test(label) && label.length <= 48;
  const address = administratorAddress(label);

  return <>
    <button className={styles.primary} disabled={busy} onClick={() => dialog.current?.showModal()}>
      New firm
    </button>
    <dialog ref={dialog} className={styles.newFirm} aria-labelledby={title} onClose={() => setLabel('')}>
      <h2 id={title}>New firm</h2>
      <p>Enter a unique firm name to review the administrator’s address.</p>
      <form onSubmit={event => {
        event.preventDefault();
        if (!valid || busy) return;
        dialog.current?.close();
        prepare(label);
      }}>
        <label>Firm name
          <input name="firm" required autoComplete="off" maxLength={48} aria-describedby={hint}
            value={label} onChange={event => setLabel(event.target.value)} />
        </label>
        <p id={hint}>Use up to 48 letters (A–Z), numbers and single spaces.</p>
        {valid && <div className={styles.preview}>
          <h3>{label}</h3>
          <p>Administrator</p>
          <bdi>{address}</bdi>
        </div>}
        <p>Requests stay in your queue for 24 hours. Verify the email address before creating the firm and inviting its administrator.</p>
        <div className={styles.actions}>
          <button type="button" onClick={() => dialog.current?.close()}>Cancel</button>
          <button className={styles.primary} type="submit" disabled={!valid || busy}>Add to queue</button>
        </div>
      </form>
    </dialog>
  </>;
}

export { administratorAddress, NewTestFirm };
