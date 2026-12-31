import { useEffect, useRef, useState } from 'react';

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

function readFrameTokens(style: CSSStyleDeclaration) {
  const pixels = (name: string) => parseFloat(style.getPropertyValue('--principle-frame-' + name));
  const sizes = {
    initialWidth: pixels('context'),
    navWidth: pixels('nav-expanded'),
    railWidth: pixels('nav-collapsed'),
    centerWidth: pixels('center-min'),
    minWidth: pixels('context-min'),
    maxWidth: pixels('context-max'),
  };
  return Object.values(sizes).every(value => Number.isFinite(value) && value > 0) ? sizes : undefined;
}

function useFrameSize() {
  const shellRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const [frameWidth, setFrameWidth] = useState(() => window.innerWidth);
  const [frameTokens, setFrameTokens] = useState<ReturnType<typeof readFrameTokens>>();
  const [measuredNavWidth, setMeasuredNavWidth] = useState(0);
  useEffect(() => {
    if (!shellRef.current) return;
    const shell = shellRef.current;
    const update = () => {
      setFrameTokens(readFrameTokens(getComputedStyle(shell)));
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

  // Before the first style measurement, size by viewport proportions.
  const sizes = frameTokens ?? {
    initialWidth: Math.round(frameWidth * .25),
    navWidth: measuredNavWidth,
    railWidth: measuredNavWidth,
    centerWidth: Math.ceil(frameWidth * .5),
    minWidth: Math.ceil(frameWidth * .15),
    maxWidth: Math.floor(frameWidth * .4),
  };
  return { shellRef, navRef, frameWidth, sizes, measured: !!frameTokens };
}

function focusRegion(target: Element, toggle: HTMLButtonElement | null) {
  if (toggle?.isSameNode(target)) return 'navigation-toggle';
  if (target.closest('aside')) return 'context';
  if (target.closest('main')) return 'workspace';
  if (target.closest('nav')) return 'navigation';
}

type Region = ReturnType<typeof focusRegion>;

function focusInWorkspace(region: Region) {
  return region === 'workspace' || region === 'navigation' || region === 'navigation-toggle';
}

function useFrameFocus(contextOpen: boolean, overlay: boolean, singleRegion: boolean) {
  const workspaceHidden = singleRegion && contextOpen;
  const navToggle = useRef<HTMLButtonElement>(null);
  const homeLink = useRef<HTMLAnchorElement>(null);
  const detailsToggle = useRef<HTMLButtonElement>(null);
  const focused = useRef<Region>(undefined);

  useEffect(() => {
    const lostFocus = document.activeElement === document.body;
    const region = focused.current;
    const hiddenByContext = workspaceHidden && focusInWorkspace(region);
    const leftContext = region === 'context' && (!contextOpen || (overlay && lostFocus));
    if (hiddenByContext || leftContext) {
      detailsToggle.current?.focus();
    } else if (singleRegion && region === 'navigation-toggle' && lostFocus) {
      homeLink.current?.focus();
    }
  }, [contextOpen, overlay, singleRegion, workspaceHidden]);

  function rememberFocus(event: React.FocusEvent) {
    focused.current = focusRegion(event.target, navToggle.current);
  }
  return { navToggle, homeLink, detailsToggle, rememberFocus, workspaceHidden };
}

function useWorkspaceLayout(homeHref: string, hasContext: boolean) {
  const railDefault = useMedia('(max-width: 1100px)');
  const overlay = useMedia('(max-width: 900px)');
  const singleRegion = useMedia('(max-width: 700px)');
  const [railChoice, setRailChoice] = useState<{ boundary: boolean; collapsed: boolean }>();
  const [detailsChoice, setDetailsChoice] = useState<{ boundary: boolean; open: boolean }>();
  const widthKey = 'principle.workspace.context-width:' + homeHref;
  const [contextWidth, setContextWidth] = useState<number | undefined>(() => {
    try {
      const raw = window.sessionStorage.getItem(widthKey);
      if (raw !== null && Number.isFinite(Number(raw))) return Number(raw);
    } catch { /* Optional session preference. */ }
  });
  const contextOpen = hasContext &&
    (detailsChoice?.boundary === overlay ? detailsChoice.open : !overlay);
  const requestedRail = railChoice?.boundary === railDefault ? railChoice.collapsed : railDefault;
  const focus = useFrameFocus(contextOpen, overlay, singleRegion);
  const { shellRef, navRef, frameWidth, sizes, measured } = useFrameSize();
  const { initialWidth, navWidth, railWidth, centerWidth, minWidth, maxWidth } = sizes;
  const preferredWidth = Math.max(minWidth, Math.min(maxWidth, contextWidth ?? initialWidth));
  const docked = contextOpen && !overlay;
  const mustRail = measured && docked
    && frameWidth - preferredWidth - navWidth < centerWidth;
  const collapsed = requestedRail || mustRail;
  const allowedWidth = Math.min(maxWidth, frameWidth - railWidth - centerWidth);
  const actualWidth = Math.min(preferredWidth, allowedWidth);
  const canResize = docked && allowedWidth >= minWidth;

  function resize(width: number) {
    if (!canResize) return;
    const boundedWidth = Math.min(allowedWidth, Math.max(minWidth, width));
    setContextWidth(boundedWidth);
    try { window.sessionStorage.setItem(widthKey, String(boundedWidth)); } catch { /* Optional session preference. */ }
  }

  function closeDetails() {
    setDetailsChoice({ boundary: overlay, open: false });
    focus.detailsToggle.current?.focus();
  }

  function toggleRail() {
    if (!mustRail) setRailChoice({ boundary: railDefault, collapsed: !collapsed });
  }

  function toggleDetails() {
    if (contextOpen) closeDetails();
    else setDetailsChoice({ boundary: overlay, open: true });
  }

  return {
    shellRef, collapsed, contextOpen, overlay, singleRegion, ...focus,
    navRef, mustRail, toggleRail, toggleDetails, closeDetails,
    canResize, minWidth, allowedWidth, actualWidth, resize,
  };
}

export { useWorkspaceLayout };
