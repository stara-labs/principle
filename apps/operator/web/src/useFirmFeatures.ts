import { useEffect, useRef, useState } from 'react';

type Feature = 'staffInvitations' | 'memberEntry' | 'membershipManagement';
type Setting = {
  firm: string;
  label: string;
  feature: Feature;
  released: boolean;
  enabled: boolean;
  version: string | null;
};
type Change = { setting: Setting; reason: string };
type SaveResult = 'saved' | 'conflict' | 'unknown';
type Pending = { setting: Setting; result: Promise<SaveResult> };
const path = '/internal/api/features';
const options = { cache: 'no-store', redirect: 'error', credentials: 'same-origin' } as const;
const unavailable = 'Features unavailable. Check operator access and refresh before making a change.';

async function readFeatures(): Promise<Setting[]> {
  const response = await fetch(path, { ...options, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Features unavailable');
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error('Invalid feature directory');
  return rows;
}

async function save({ setting, reason }: Change): Promise<SaveResult> {
  const { firm, feature, enabled, version } = setting;
  const change = enabled
    ? { enabled: false, confirm: 'disable' }
    : { enabled: true, confirm: 'enable' };
  try {
    const response = await fetch(path, {
      ...options, method: 'POST', signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ firm, feature, ...change, expected: version, reason }),
    });
    if (response.status === 409) return 'conflict';
    if (response.status === 200 && (await response.json()).changed === true) return 'saved';
  } catch {
    // Only read back after a lost reply. A second write could undo a newer decision.
  }
  return 'unknown';
}

function outcome(rows: Setting[], previous: Setting, result: SaveResult) {
  if (result === 'conflict') return 'Change declined. Review the current settings before trying again.';
  const row = rows.find(item => item.firm === previous.firm && item.feature === previous.feature);
  if (result === 'saved' && row?.released && row.enabled !== previous.enabled && row.version !== previous.version) {
    return 'Feature updated.';
  }
  return 'Change unconfirmed. Check the current settings before taking further action.';
}

// Returning from a hidden page must also wait for its one in-flight write.
async function readBack(pending: Pending | null) {
  try {
    const result = await pending?.result;
    const rows = await readFeatures();
    if (pending && result) return { rows, paused: false, message: outcome(rows, pending.setting, result) };
    return { rows, paused: false, message: rows.length ? '' : 'No firms assigned for feature management.' };
  } catch {
    return { rows: [], paused: true, message: (pending ? 'Change unconfirmed. ' : '') + unavailable };
  }
}

function usePageRefresh(clear: () => void, refresh: (background?: boolean) => void) {
  useEffect(() => {
    document.title = 'Firm features | Principle';
    const visibility = () => document.hidden ? clear() : refresh();
    const hide = () => { document.body.hidden = true; };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) window.location.reload(); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', restore);
    const poll = window.setInterval(() => refresh(true), 30000);
    refresh();
    return () => {
      clear();
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', restore);
    };
  }, []);
}

function useFirmFeatures() {
  const [rows, setRows] = useState<Setting[]>([]);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('Checking operator access…');
  const generation = useRef(0);
  const status = useRef<HTMLParagraphElement>(null);
  const write = useRef<Pending | null>(null);
  const pollingPaused = useRef(false);

  async function refresh(request?: Change, background = false) {
    if (document.hidden || (write.current && (background || request))) return;
    const id = ++generation.current;
    if (request) write.current = { setting: request.setting, result: save(request) };
    const pending = write.current;
    if (!background) {
      setBusy(true);
      setMessage(pending ? 'Saving change…' : 'Checking current features…');
    }
    const current = await readBack(pending);
    if (id !== generation.current) return;
    // A successfully read empty directory remains eligible for polling.
    pollingPaused.current = current.paused;
    setRows(current.rows);
    setMessage(current.message);
    write.current = null;
    setBusy(false);
    if (pending) status.current?.focus();
  }

  usePageRefresh(() => {
    generation.current++;
    setRows([]);
    setBusy(false);
    setMessage(pollingPaused.current ? unavailable : 'Checking operator access…');
  }, background => {
    if (!pollingPaused.current) void refresh(undefined, background);
  });
  return { rows, busy, message, refresh, status, clearMessage: () => setMessage('') };
}

export { useFirmFeatures };
export type { Feature, Setting };
