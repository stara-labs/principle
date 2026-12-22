import React, { type CSSProperties, type ReactNode, useId, useRef, useState } from 'react';
import '@fontsource-variable/inter';
import { usePreviewLayout } from './usePreviewLayout';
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

type Layout = ReturnType<typeof usePreviewLayout>;

function Navigation({ layout, homeHref }: { layout: Layout; homeHref: string }) {
  const navId = useId();
  const { navRef, workspaceHidden, singleRegion, navToggle, collapsed, mustRail, toggleRail, homeLink } = layout;
  return <nav ref={navRef} aria-label="Workspace navigation" className={styles.navigation} inert={workspaceHidden}>
    <header className={styles.bar}>
      <span className={styles.brand}>Principle</span>
      {!singleRegion && (
        <button type="button" ref={navToggle} className={styles.navToggle}
          aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'}
          aria-controls={navId} aria-expanded={!collapsed}
          title={mustRail ? 'More space is needed to expand navigation' : undefined}
          aria-disabled={mustRail || undefined}
          onClick={toggleRail}>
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
  </nav>;
}

function ContextHandle({ layout, contextId }: { layout: Layout; contextId: string }) {
  const drag = useRef<{ startX: number; width: number } | undefined>(undefined);
  const { minWidth, allowedWidth, actualWidth, resize } = layout;
  return <div className={styles.resize} role="separator" tabIndex={0}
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
    onLostPointerCapture={() => { drag.current = undefined; }} />;
}

type ControlsProps = {
  layout: Layout;
  theme: Theme;
  toggleTheme(): void;
  contextId: string;
  hasContext: boolean;
};

function Controls({ layout, theme, toggleTheme, contextId, hasContext }: ControlsProps) {
  const { detailsToggle, contextOpen, toggleDetails } = layout;
  const { label, Icon } = theme === 'dark'
    ? { label: 'Switch to light theme', Icon: LightIcon }
    : { label: 'Switch to dark theme', Icon: DarkIcon };
  return <div className={styles.controls} role="group" aria-label="Appearance and context">
    <button type="button" aria-label={label} onClick={toggleTheme}>
      <Icon />
    </button>
    {hasContext && <button type="button" ref={detailsToggle}
      aria-label={contextOpen ? 'Hide context' : 'Show context'}
      aria-controls={contextId} aria-expanded={contextOpen}
      onClick={toggleDetails}>
      <PanelIcon right />
    </button>}
  </div>;
}

function PreviewFrame({ homeHref, workspace, context }: FrameProps) {
  const workspaceId = useId();
  const contextId = useId();
  const headingId = useId();
  const [theme, setTheme] = useState(savedTheme);
  const layout = usePreviewLayout(homeHref, !!context);
  const { shellRef, collapsed, contextOpen, overlay, singleRegion, workspaceHidden,
    canResize, actualWidth, closeDetails, rememberFocus } = layout;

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
      onFocusCapture={rememberFocus}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && contextOpen && overlay) {
          event.stopPropagation();
          closeDetails();
        }
      }}>
      {!workspaceHidden && <a className={styles.skip} href={`#${workspaceId}`}>Skip to workspace</a>}
      <Navigation layout={layout} homeHref={homeHref} />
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
      <Controls layout={layout} theme={theme} toggleTheme={toggleTheme} contextId={contextId} hasContext={!!context} />
      {context && <aside id={contextId} aria-labelledby={headingId} className={styles.context} hidden={!contextOpen}>
        {canResize && <ContextHandle layout={layout} contextId={contextId} />}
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

function ShellPreview({ audience, children }: {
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

export { ShellPreview as default };
