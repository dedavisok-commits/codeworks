import { create } from 'zustand';

/** Page routing for the Windows 11 shell: one page at a time, like the Windows Settings app. */
export type Page = 'home' | 'sessions' | 'projects' | 'session' | 'activity' | 'design' | 'files' | 'preview' | 'history' | 'system' | 'settings' | 'control' | 'help';
export type SessionTab = 'chat' | 'terminal' | 'activity' | 'files';
export interface Route { page: Page; tmux?: string; sessionId?: string; tab?: SessionTab; params?: Record<string, unknown> }

interface NavState { route: Route; go(r: Route): void }

/**
 * A Help link opened in a new tab or window: its address is /#help/<topic>[/<anchor>] (helpHref in help/format.ts), so
 * the page opens on Help there. The address is tidied back to plain afterwards.
 */
export function helpRouteFromHash(hash: string): Route | null {
  const m = /^#help\/([a-z0-9-]+)(?:\/([a-z0-9-]+))?$/.exec(hash);
  return m ? { page: 'help', params: { topic: m[1], ...(m[2] ? { anchor: m[2] } : {}) } } : null;
}

/**
 * A start link (feature start-links): `#start?...`. The address part is kept here, in memory only, and the address is tidied so a
 * reload does not open the dialog again. Nothing is read from it here: the feature's component takes it once the person is signed in.
 * Capped, so a huge address is not held.
 */
let startLinkHash: string | null = null;
let startLinkAt = 0;
export function captureStartLink(hash: string): boolean {
  if (!hash.startsWith('#start?')) return false;
  startLinkHash = hash.slice(0, 20000);
  startLinkAt = Date.now();
  try { history.replaceState(history.state, '', `${location.pathname}${location.search}`); } catch { /* left as it is */ }
  return true;
}
/** The captured start link's address part, once (null: none waiting). */
/** A link kept for more than about two minutes is dropped (a feature turned on later must not open an old link). */
export function takeStartLink(): string | null { const h = startLinkHash; startLinkHash = null; return h && Date.now() - startLinkAt < 120_000 ? h : null; }

const read = (): Route => {
  try { captureStartLink(location.hash); } catch { /* no address to read */ }
  let help: Route | null = null;
  try { help = helpRouteFromHash(location.hash); } catch { /* no address to read */ }
  if (help) {
    try { history.replaceState(history.state, '', `${location.pathname}${location.search}`); } catch { /* left as it is */ }
    try { sessionStorage.setItem('cw-route', JSON.stringify(help)); } catch { /* private mode */ }
    return help;
  }
  try { const r = JSON.parse(sessionStorage.getItem('cw-route') ?? 'null'); if (r?.page) return r; } catch { /* none */ }
  return { page: 'home' };
};

export const useNav = create<NavState>((set) => ({
  route: read(),
  go: (route) => {
    try { sessionStorage.setItem('cw-route', JSON.stringify(route)); } catch { /* private mode */ }
    set({ route });
  },
}));

export const go = (r: Route) => useNav.getState().go(r);
