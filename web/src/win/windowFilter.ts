import { create } from 'zustand';
import { featureOnNow, useFeatures } from '../features/state';

/**
 * Which windows the Add window menus offer first, and which layout a project with nothing saved opens with, for the role the
 * person chose (the Role presets feature). Plain state with nothing of the feature in it: the feature's web part
 * writes it (features/role-presets), the menus and defaultLayout read it. The last value is kept in this browser so the first
 * layout made after a reload already follows it. A role never removes a window: what the filter hides stays behind "Show all
 * windows" in every menu, and saved layouts are never touched.
 */
export interface RoleView {
  /** The chosen role's id, or null (no choice, or the feature is off). */
  role: string | null;
  /** The window kinds to offer first (null: all of them). */
  windows: readonly string[] | null;
  /** The starting layout for a project with nothing saved (null: the standard one). */
  layout: 'guide' | null;
}
const NONE: RoleView = { role: null, windows: null, layout: null };
const KEY = 'cw-role-view';
const SHOW_ALL = 'cw-role-show-all';

function load(): RoleView {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<RoleView> | null;
    if (!j || typeof j !== 'object') return NONE;
    return { role: typeof j.role === 'string' ? j.role : null, windows: Array.isArray(j.windows) ? j.windows.filter((x): x is string => typeof x === 'string') : null, layout: j.layout === 'guide' ? 'guide' : null };
  } catch { return NONE; }
}

interface State { view: RoleView; showAll: boolean; setView(v: RoleView): void; setShowAll(b: boolean): void }
export const useWindowFilter = create<State>((set) => ({
  view: load(),
  showAll: (() => { try { return localStorage.getItem(SHOW_ALL) === '1'; } catch { return false; } })(),
  setView: (view) => { try { if (view.role === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, JSON.stringify(view)); } catch { /* private mode */ } set({ view }); },
  setShowAll: (showAll) => { try { localStorage.setItem(SHOW_ALL, showAll ? '1' : '0'); } catch { /* private mode */ } set({ showAll }); },
}));

/** The role feature's id: the filter means nothing while it is off, whatever this browser remembered. */
export const ROLE_FEATURE = 'role-presets';

/** The role view that counts: the remembered one while the feature is on, else none. */
export function useRoleView(): RoleView {
  const view = useWindowFilter((s) => s.view);
  const info = useFeatures();
  return info?.find((f) => f.id === ROLE_FEATURE)?.on ? view : NONE;
}
export const roleViewNow = (): RoleView => (featureOnNow(ROLE_FEATURE) ? useWindowFilter.getState().view : NONE);

/** These kinds as the menus offer them: all of them, or only the role's while the short list is on. A-to-Z order is kept. */
export function filterKinds<T extends string>(kinds: readonly T[], view: RoleView, showAll: boolean): T[] {
  if (!view.windows || showAll) return [...kinds];
  const allowed = new Set(view.windows);
  return kinds.filter((k) => allowed.has(k));
}

/** The layout a project with nothing saved opens with, by the role: read when a layout is made, not as a hook. */
export const roleLayout = (): 'guide' | null => roleViewNow().layout;
