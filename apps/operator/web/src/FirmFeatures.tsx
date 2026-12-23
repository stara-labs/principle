import React, { useEffect, useRef, useState } from 'react';
import { useFirmFeatures, type Feature, type Setting } from './useFirmFeatures';
import styles from './OperatorPanel.module.css';

const descriptions = {
  staffInvitations: {
    label: 'Staff invitations',
    effect: 'Controls whether firm administrators can view and manage invitations. Existing invitations keep their expiry.',
  },
  memberEntry: {
    label: 'Member sign-in',
    effect: 'Controls staff invitation acceptance, member sign-in and profile access. Administrator sign-in remains available.',
  },
  membershipManagement: {
    label: 'Membership management',
    effect: 'Controls whether administrators can view, suspend, restore or remove memberships. Existing suspensions remain in force.',
  },
};

function featureStatus(row: Setting) {
  if (!row.released) return 'Unreleased';
  return row.enabled ? 'Enabled' : 'Disabled';
}

function action(setting: Setting) {
  const feature = descriptions[setting.feature].label.toLowerCase();
  if (setting.enabled) return { label: 'Disable ' + feature, confirmation: 'Confirm disabling ' + feature };
  return { label: 'Enable ' + feature, confirmation: 'Confirm enabling ' + feature };
}

type Review = { setting: Setting; cancel: () => void; save: (reason: string) => void };

function ConfirmFeature({ setting, cancel, save }: Review) {
  const { label, confirmation } = action(setting);
  const reason = useRef<HTMLSelectElement>(null);
  const [purpose, setPurpose] = useState('');
  useEffect(() => { reason.current?.focus(); }, []);
  return <form className={styles.review} onSubmit={event => {
    event.preventDefault();
    if (purpose) save(purpose);
  }}>
    <h3 id="decision">{label} for <bdi>{setting.label}</bdi>?</h3>
    <p id="effect">{descriptions[setting.feature].effect}</p>
    <p>Applies to this firm until changed or withdrawn. The operator and reason will be recorded.</p>
    <label>Reason
      <select ref={reason} required value={purpose} onChange={event => setPurpose(event.target.value)} aria-describedby="decision effect">
        <option value="" disabled>Choose a reason</option>
        <option value="approved_rollout">Approved rollout</option>
        <option value="support_request">Support request</option>
        <option value="incident_response">Incident response</option>
      </select>
    </label>
    <div className={styles.actions}>
      <button className={styles.primary} disabled={!purpose} aria-describedby="decision effect">
        {confirmation}
      </button>
      <button type="button" onClick={cancel}>Cancel</button>
    </div>
  </form>;
}

type Directory = ReturnType<typeof useFirmFeatures>;

function FeatureList({ rows, refresh, busy }: Pick<Directory, 'rows' | 'refresh' | 'busy'>) {
  const [reviewing, setReviewing] = useState<Feature | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const selected = rows.find(row => row.feature === reviewing);
  useEffect(() => {
    if (!reviewing && trigger.current) trigger.current.focus();
  }, [reviewing]);

  return <section>
    <h2><bdi>{rows[0].label}</bdi></h2>
    <p>Firm ID {rows[0].firm}</p>
    <ul className={styles.features}>
      {rows.map(row => <li key={row.feature}>
        <div>
          <h3>{descriptions[row.feature].label}</h3>
          <p>{featureStatus(row)}</p>
        </div>
        {row.released && <button disabled={busy || !!selected} onClick={event => {
          trigger.current = event.currentTarget;
          setReviewing(row.feature);
        }}>{action(row).label}</button>}
      </li>)}
    </ul>
    {!busy && selected && <ConfirmFeature setting={selected} cancel={() => setReviewing(null)}
      save={reason => { setReviewing(null); void refresh({ setting: selected, reason }); }} />}
  </section>;
}

function FirmFeatures() {
  const { rows, busy, message, refresh, status, clearMessage } = useFirmFeatures();
  const [firm, setFirm] = useState('');
  const firms = new Map(rows.map(row => [row.firm, row.label]));
  const selected = rows.filter(row => row.firm === firm);
  // A newly observed version or release withdraws any review of the old state.
  const revision = JSON.stringify(selected);
  return <main className={styles.panel}>
    <strong className={styles.environment}>Staging · Synthetic delivery only</strong>
    <nav aria-label="Internal operations">Principle · Internal operations <a href="/internal/onboarding">First administrator invitations</a>
      <a href="/internal/sign-in/logout">Sign out</a>
    </nav>
    <h1>Firm features</h1>
    <p>Choose an assigned firm to manage its released features. Members still need the appropriate role and permissions.</p>
    <p ref={status} tabIndex={-1} role="status" aria-atomic="true">{message}</p>
    <button disabled={busy} onClick={() => void refresh()}>Refresh features</button>
    {rows.length > 0 && <label>Firm
      <select value={firms.has(firm) ? firm : ''} disabled={busy} onChange={event => { clearMessage(); setFirm(event.target.value); }}>
        <option value="">Choose a firm</option>
        {[...firms].map(([id, label]) => <option key={id} value={id}>{label} · {id}</option>)}
      </select>
    </label>}
    {selected.length > 0 && <FeatureList key={revision} rows={selected} busy={busy} refresh={refresh} />}
  </main>;
}

export { FirmFeatures };
