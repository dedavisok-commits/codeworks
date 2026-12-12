import { lazy, type ComponentType } from 'react';

/**
 * React.lazy that survives a deploy: if the page's code file can't be loaded (an open app asking for a file from an
 * older build), reload the app once to pick up the new build instead of showing a blank page.
 */
export function lazyPage<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) { // eslint-disable-line @typescript-eslint/no-explicit-any
  return lazy(() => load().catch((err: unknown) => {
    const key = 'cw-chunk-reload-at';
    let last = 0;
    try { last = Number(sessionStorage.getItem(key) ?? 0); } catch { /* blocked */ }
    if (Date.now() - last > 30_000) {
      try { sessionStorage.setItem(key, String(Date.now())); } catch { /* blocked */ }
      location.reload();
      return new Promise<{ default: T }>(() => undefined); // never resolves; the page is reloading
    }
    throw err;
  }));
}
