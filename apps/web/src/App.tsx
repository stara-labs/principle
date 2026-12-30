import { Organization } from './Organization';
import { InitialActivation, SignIn } from './InitialActivation';
import { Invitations } from './Invitations';
import React, { useEffect, useState } from 'react';
import theme from './Theme.module.css';
import ShellPreview from './ShellPreview';

type SampleRecord = {
  key: string;
  label: string;
};

function isSampleRecord(value: unknown): value is SampleRecord {
  return typeof value === 'object'
    && value !== null
    && !Array.isArray(value)
    && Object.keys(value).length === 2
    && 'key' in value
    && typeof value.key === 'string'
    && 'label' in value
    && typeof value.label === 'string';
}

// Only the API's exact missing-record response means an empty sample.
async function isMissingRecord(response: Response) {
  const mediaType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') return false;
  const body: unknown = await response.json();
  return typeof body === 'object' && body !== null && Object.keys(body).length === 1
    && 'error' in body && body.error === 'not found';
}

type ViewState =
  | { status: 'loading' }
  | { status: 'success'; record: SampleRecord }
  | { status: 'empty' }
  | { status: 'error' };

function previewFor(path: string) {
  if (path === '/preview/cpa') return { audience: 'cpa', name: 'CPA workspace' } as const;
  if (path === '/preview/client') return { audience: 'client', name: 'Client workspace' } as const;
}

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
  const preview = previewFor(path);
  const previewName = preview?.name;
  useEffect(() => {
    if (!previewName) return;
    const previousTitle = document.title;
    document.title = `${previewName} | Principle`;
    return () => { document.title = previousTitle; };
  }, [previewName]);
  if (path === '/organization') return <Organization onAccessEnded={leaveFirm} />;
  if (path === '/sign-in') return <SignIn accessEnded={accessEnded} />;
  if (path === '/join') return <InitialActivation staff />;
  if (path === '/activate') return <InitialActivation />;
  if (path === '/admin/invitations') return <Invitations onAccessEnded={leaveFirm} />;
  if (preview?.audience === 'cpa') {
    return <ShellPreview audience="cpa"><SampleRecordView nested /></ShellPreview>;
  }
  if (preview?.audience === 'client') return <ShellPreview audience="client" />;
  return <main className={theme.returns}><SampleRecordView /></main>;
}

// Preserve the API fixture used by release checks without presenting its
// storage key or fixture label as a document name.
function returnTitle(record: SampleRecord) {
  if (record.key === 'sample-return' && record.label === 'Sample return') return 'Tax return';
  return record.label;
}

function SampleRecordView({ nested = false }: { nested?: boolean }) {
  const [state, setState] = useState<ViewState>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();

    async function loadRecord() {
      try {
        const response = await fetch('/api/records/sample-return', {
          method: 'GET',
          signal: controller.signal,
        });
        if (response.status === 404 && await isMissingRecord(response)) {
          if (!controller.signal.aborted) setState({ status: 'empty' });
          return;
        }
        if (response.status !== 200) {
          throw new Error('Sample record request failed');
        }

        const record: unknown = await response.json();
        if (!isSampleRecord(record)) {
          throw new Error('Invalid sample record response');
        }
        if (!controller.signal.aborted) {
          setState({ status: 'success', record });
        }
      } catch {
        if (!controller.signal.aborted) {
          setState({ status: 'error' });
        }
      }
    }

    void loadRecord();
    return () => controller.abort();
  }, []);

  return (
    <>
      {nested ? <h2>Returns</h2> : <h1>Returns</h1>}
      <div role="status">
        {state.status === 'loading' && <p>Loading returns…</p>}
        {state.status === 'empty' && <p>No returns yet.</p>}
      </div>
      <div role="alert">
        {state.status === 'error' && <p>Unable to load returns.</p>}
      </div>
      {state.status === 'success' && (
        <ul>
          <li>{returnTitle(state.record)}</li>
        </ul>
      )}
    </>
  );
}

export { App as default };
