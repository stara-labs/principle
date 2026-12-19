import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { onTestFinished, vi } from 'vitest';

function view() {
  const url = location.href;
  const title = document.title;
  const mount = document.createElement('div');
  const root = createRoot(mount);
  let mounted = true;
  function close() {
    if (mounted) act(() => root.unmount());
    mounted = false;
  }
  onTestFinished(() => {
    try { close(); } finally {
      mount.remove();
      vi.restoreAllMocks();
      vi.useRealTimers();
      vi.unstubAllGlobals();
      window.history.replaceState(null, '', url);
      document.title = title;
    }
  });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  document.body.append(mount);
  return { mount, root, close };
}

type View = ReturnType<typeof view>;
export { view };
export type { View };
