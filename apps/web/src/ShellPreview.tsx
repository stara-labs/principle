import React, { type CSSProperties, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import '@fontsource-variable/inter';
import styles from './ShellPreview.module.css';

const views = {
  cpa: {
    title: 'CPA workspace',
    path: '/preview/cpa',
    contextTitle: 'Record context',
    detailTitle: 'Data source',
    detail: 'This record comes from the synthetic staging dataset.',
  },
  client: {
    title: 'Client workspace',
    path: '/preview/client',
    contextTitle: 'What happens next',
    detailTitle: 'Firm review',
    detail: 'In this example, the firm reviews the return before requesting any follow-up.',
  },
} as const;


type FrameProps = {
  homeHref: string;
  workspace: { title: string; body: ReactNode };
  context?: { title: string; body: ReactNode };
};

type Theme = 'light' | 'dark';

function savedTheme(): Theme {
  try {
    const value = window.localStorage.getItem('principle.preview.theme');
    if (value === 'light' || value === 'dark') return value;
  } catch { /* The appearance control still works if storage is unavailable. */ }
  return 'dark';
}

function useMedia(query: string) {
  const [match, setMatch] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const media = window.matchMedia?.(query);
    if (!media) return;
    const update = () => setMatch(media.matches);
    media.addEventListener('change', update);
    update();
    return () => media.removeEventListener('change', update);
  }, [query]);
  return match;
}

function PreviewFrame({ homeHref, workspace, context }: FrameProps) {
  const workspaceId = useId();
  const navId = useId();
  const contextId = useId();
  const headingId = useId();
  const shellRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const navToggle = useRef<HTMLButtonElement>(null);
  const homeLink = useRef<HTMLAnchorElement>(null);
  const detailsToggle = useRef<HTMLButtonElement>(null);
  const focusedRegion = useRef<'context' | 'workspace' | 'navigation' | 'navigation-toggle' | undefined>(undefined);
  const [theme, setTheme] = useState(savedTheme);
  const railDefault = useMedia('(max-width: 1100px)');
  const overlay = useMedia('(max-width: 900px)');
  const singleRegion = useMedia('(max-width: 700px)');
  const [railChoice, setRailChoice] = useState<{ boundary: boolean; collapsed: boolean }>();
  const [detailsChoice, setDetailsChoice] = useState<{ boundary: boolean; open: boolean }>();
  const widthKey = 'principle.preview.context-width:' + homeHref;
  const [contextWidth, setContextWidth] = useState<number | undefined>(() => {
    try {
      const raw = window.sessionStorage.getItem(widthKey);
      if (raw !== null && Number.isFinite(Number(raw))) return Number(raw);
    } catch { /* Optional session preference. */ }
  });
  const [frameWidth, setFrameWidth] = useState(() => window.innerWidth);
  const [frameTokens, setFrameTokens] = useState<number[]>([]);
  const [measuredNavWidth, setMeasuredNavWidth] = useState(0);
  const drag = useRef<{ startX: number; width: number } | undefined>(undefined);
  const contextOpen = Boolean(context) &&
    (detailsChoice?.boundary === overlay ? detailsChoice.open : !overlay);
  const requestedRail = railChoice?.boundary === railDefault ? railChoice.collapsed : railDefault;
  const workspaceHidden = singleRegion && contextOpen;

  useEffect(() => {
    if (workspaceHidden && (focusedRegion.current === 'workspace' ||
        focusedRegion.current === 'navigation' || focusedRegion.current === 'navigation-toggle')) {
      detailsToggle.current?.focus();
    } else if (singleRegion && focusedRegion.current === 'navigation-toggle' &&
        document.activeElement === document.body) {
      homeLink.current?.focus();
    } else if ((!contextOpen || overlay) && focusedRegion.current === 'context' &&
        (document.activeElement === document.body || !contextOpen)) {
      detailsToggle.current?.focus();
    }
  }, [contextOpen, overlay, singleRegion, workspaceHidden]);

  useEffect(() => {
    if (!shellRef.current) return;
    const shell = shellRef.current;
    const update = () => {
      const style = getComputedStyle(shell);
      setFrameTokens(['context', 'nav-expanded', 'nav-collapsed', 'center-min', 'context-min', 'context-max']
        .map((name) => parseFloat(style.getPropertyValue('--principle-frame-' + name))));
      setFrameWidth(shell.clientWidth);
      // A compact rail cannot tell us the space its expanded labels need.
      if (shell.dataset.navigation === 'expanded' && !shell.dataset.singleRegion) {
        setMeasuredNavWidth(navRef.current?.offsetWidth ?? 0);
      }
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(shell);
    if (navRef.current) observer.observe(navRef.current);
    return () => observer.disconnect();
  }, []);

  const hasFrameTokens = frameTokens.length === 6 &&
    frameTokens.every((value) => Number.isFinite(value) && value > 0);
  // Before the first style measurement, size by viewport proportions.
  const [initialWidth, navWidth, railWidth, centerWidth, minWidth, maxWidth] = hasFrameTokens
    ? frameTokens
    : [Math.round(frameWidth * .25), measuredNavWidth, measuredNavWidth,
      Math.ceil(frameWidth * .5), Math.ceil(frameWidth * .15), Math.floor(frameWidth * .4)];
  const preferredWidth = Math.max(minWidth, Math.min(maxWidth, contextWidth ?? initialWidth));
  const mustRail = hasFrameTokens && contextOpen && !overlay
    && frameWidth - preferredWidth - navWidth < centerWidth;
  const collapsed = requestedRail || mustRail;
  const allowedWidth = Math.min(maxWidth, frameWidth - railWidth - centerWidth);
  const actualWidth = Math.min(preferredWidth, allowedWidth);
  const canResize = contextOpen && !overlay && allowedWidth >= minWidth;

  function resize(width: number) {
    if (!canResize) return;
    const boundedWidth = Math.min(allowedWidth, Math.max(minWidth, width));
    setContextWidth(boundedWidth);
    try { window.sessionStorage.setItem(widthKey, String(boundedWidth)); } catch { /* Optional session preference. */ }
  }

  function closeDetails() {
    setDetailsChoice({ boundary: overlay, open: false });
    detailsToggle.current?.focus();
  }

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    try { window.localStorage.setItem('principle.preview.theme', next); } catch { /* Optional persistence. */ }
  }

  return (
    <div ref={shellRef} className={styles.shell} data-theme={theme}
      data-navigation={collapsed ? 'compact' : 'expanded'}
      data-context={contextOpen ? 'present' : 'absent'}
      data-overlay={overlay || undefined}
      data-single-region={singleRegion || undefined}
      style={canResize ? { '--context-width': `${actualWidth}px` } as CSSProperties : undefined}
      onFocusCapture={(event) => {
        focusedRegion.current = navToggle.current?.isSameNode(event.target) ? 'navigation-toggle'
          : event.target.closest('aside') ? 'context'
          : event.target.closest('main') ? 'workspace'
          : event.target.closest('nav') ? 'navigation' : undefined;
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && contextOpen && overlay) {
          event.stopPropagation();
          closeDetails();
        }
      }}>
      {!workspaceHidden && <a className={styles.skip} href={`#${workspaceId}`}>Skip to workspace</a>}
      <nav ref={navRef} aria-label="Workspace navigation" className={styles.navigation} inert={workspaceHidden}>
        <header className={styles.bar}>
          <span className={styles.brand}>Principle</span>
          {!singleRegion && (
            <button type="button" ref={navToggle} className={styles.navToggle}
              aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'}
              aria-controls={navId} aria-expanded={!collapsed}
              title={mustRail ? 'More space is needed to expand navigation' : undefined}
              aria-disabled={mustRail || undefined}
              onClick={() => !mustRail && setRailChoice({ boundary: railDefault, collapsed: !collapsed })}>
              <PanelIcon />
            </button>
          )}
        </header>
        <div id={navId} className={styles.destinations}>
          <a ref={homeLink} className={styles.home} href={homeHref} aria-current="page" data-tooltip="Home">
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 10.5 12 4l8 6.5V20H4zM9 20v-6h6v6" /></svg>
            <span>Home</span>
          </a>
        </div>
      </nav>
      <main id={workspaceId} tabIndex={-1} className={styles.workspace} inert={workspaceHidden}>
        <header className={styles.bar}>
          <span className={styles.bandTitle}>Home</span>
          <span className={styles.previewLabel}>Synthetic preview</span>
        </header>
        <div className={styles.content} tabIndex={0} aria-label="Workspace content">
          <div className={styles.intro}><h1>{workspace.title}</h1></div>
          <div className={styles.workspaceSection}>{workspace.body}</div>
        </div>
      </main>
      <div className={styles.controls} role="group" aria-label="Appearance and context">
        <button type="button" aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          onClick={toggleTheme}>
          {theme === 'dark' ? <LightIcon /> : <DarkIcon />}
        </button>
        {context && <button type="button" ref={detailsToggle}
          aria-label={contextOpen ? 'Hide context' : 'Show context'}
          aria-controls={contextId} aria-expanded={contextOpen}
          onClick={() => contextOpen ? closeDetails() : setDetailsChoice({ boundary: overlay, open: true })}>
          <PanelIcon right />
        </button>}
      </div>
      {context && <aside id={contextId} aria-labelledby={headingId} className={styles.context} hidden={!contextOpen}>
        {canResize && <div className={styles.resize} role="separator" tabIndex={0}
          aria-label="Resize context" aria-orientation="vertical" aria-controls={contextId}
          aria-valuemin={minWidth} aria-valuemax={allowedWidth} aria-valuenow={actualWidth}
          aria-valuetext={`${Math.round(actualWidth)} pixels`}
          onKeyDown={(event) => {
            const next = new Map([['ArrowLeft', actualWidth + 8], ['ArrowRight', actualWidth - 8],
              ['Home', minWidth], ['End', allowedWidth]]).get(event.key);
            if (next !== undefined) { event.preventDefault(); resize(next); }
          }}
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { startX: event.clientX, width: actualWidth };
          }}
          onPointerMove={(event) => {
            if (drag.current) resize(drag.current.width + drag.current.startX - event.clientX);
          }}
          onLostPointerCapture={() => { drag.current = undefined; }} />}
        <header className={styles.bar}>
          <h2 className={styles.bandTitle} id={headingId}>{context.title}</h2>
        </header>
        <div className={styles.contextContent} tabIndex={0} aria-label="Context content">{context.body}</div>
      </aside>}
    </div>
  );
}

function PanelIcon({ right = false }: { right?: boolean }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24">
    <rect x="3" y="4" width="18" height="16" rx="2" /><path d={right ? 'M16 4v16' : 'M8 4v16'} />
  </svg>;
}

function LightIcon() {
  return <svg aria-hidden="true" viewBox="0 0 24 24">
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
  </svg>;
}

function DarkIcon() {
  return <svg aria-hidden="true" viewBox="0 0 24 24">
    <path d="M20 15a8.5 8.5 0 0 1-11-11A8.5 8.5 0 1 0 20 15Z" />
  </svg>;
}

export default function ShellPreview({ audience, children }: {
  audience: keyof typeof views;
  children?: ReactNode;
}) {
  const view = views[audience];
  return (
    <PreviewFrame
      homeHref={view.path}
      workspace={{
        title: view.title,
        body: audience === 'cpa' ? children : (
          <>
            <h2>Sample return</h2>
            <dl className={styles.sampleRows}>
              <dt>Status</dt><dd>Waiting for review</dd>
            </dl>
          </>
        ),
      }}
      context={{
        title: view.contextTitle,
        body: <><h3>{view.detailTitle}</h3><p>{view.detail}</p></>,
      }}
    />
  );
}
