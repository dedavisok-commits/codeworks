import { create } from 'zustand';
import { api } from '../lib/api';
import { useApp } from '../store/app';
import { addFloating, addGroup, floatsOf, frontOf, isGroup, membersOf, removeWin, setFront, spotOf, withMembers, winsOf } from './docking';
import { bringToFront, followSpots, renameSession } from './winctl';
import { groupByKey, groupFront, groupKinds } from './groups';
import { EXTRA, SCREEN, type Extra } from './screens/protocol';
import { viewInEdition } from './editionViews';
import { ALL_VIEWS, type ViewKind } from './viewKinds';
import { roleLayout, roleViewNow } from './windowFilter';

/** The window list is in viewKinds.ts (one line per kind); this is the same table, with the home-only kinds in it at home. */
export const VIEWS = ALL_VIEWS;
export type { ViewKind };
/** Every kind this edition has, A to Z by its label, for the menus that list them (the Add window list in
 *  alphabetical order). The clean edition leaves out the home-only kinds (editionViews.ts). */
export const VIEW_KINDS_AZ: ViewKind[] = (Object.keys(VIEWS) as ViewKind[]).filter(viewInEdition).sort((a, b) => VIEWS[a].label.localeCompare(VIEWS[b].label));

/** One window inside a group spot, other than the spot's own (first) window. */
export interface Tab { id: string; view: ViewKind; scale: number }
/**
 * A window spot: a column cell or a float. It may hold several windows as tabs (a window group): its own window first
 * (the host, whose id is the spot's), then `tabs`. Without tabs it is a plain window, saved exactly as before groups.
 */
export interface Win {
  id: string; view: ViewKind; size: number; scale: number;
  /** The spot's other windows, in tab order after the spot's own window (absent: a plain window; never saved empty). */
  tabs?: Tab[];
  /** The window shown in front, when it is one of `tabs` (absent or unknown: the spot's own). */
  front?: string;
  /** Maximized over the whole worksheet (docked: at most one per worksheet; a float keeps its own rect for Restore).
   *  Never saved as false: the key is dropped. */
  max?: true;
}
/** A column of windows stacked top to bottom. Each column splits its own height, so resizing one window only
 * moves the window above/below it in that column. */
export interface Col { id: string; size: number; windows: Win[] }
/** Docked columns, plus windows floating over them (see docking.ts). */
export interface Layout { cols: Col[]; floats?: Array<Win & { x: number; y: number; w: number; h: number; min?: true; snapped?: { w: number; h: number } }> }
/** 1.x/early-2.0 saved layouts were rows of windows. */
interface LegacyRow { id: string; size: number; windows: Win[] }

let n = 0;
/** Unique across windows too: each window's counter starts at 0, and windows move between screens.
 * Stays inside `[\w-]{1,64}`, which a Browser window's server tab key needs (server ws.ts). */
const uid = () => `w${Date.now().toString(36)}${(n++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const win = (view: ViewKind, size: number): Win => ({ id: uid(), view, size, scale: 1 });

/**
 * A ready-made group's spot (groups.ts), `front` shown first when this build has it: only the kinds this build and
 * edition have; one kind is a plain window, none is nothing. groups.ts imports this file, so it is read only here, when
 * called, never as this file loads.
 */
function groupSpot(key: string, size: number, front?: ViewKind, allow?: readonly string[] | null): Win | null {
  let kinds: ViewKind[] = [], first: ViewKind | undefined;
  try {
    const g = groupByKey(key);
    // `allow`: only these kinds of the group (the "Guide me" layout shows no window its list does not offer).
    if (g) { kinds = groupKinds(g, true).filter((k) => !allow || allow.includes(k)); first = front && kinds.includes(front) ? front : groupFront(g, true); }
  } catch { return null; } // groups.ts still loading (it was imported first and is waiting for this file)
  if (!kinds.length) return null;
  const ms: Tab[] = kinds.map((view) => ({ id: uid(), view, scale: 1 }));
  return withMembers({ id: ms[0].id, view: ms[0].view, size, scale: 1 }, ms, ms.find((m) => m.view === first)?.id);
}

/** A column of these spots (those that exist), their heights spread to 100. */
function spotCol(size: number, spots: Array<Win | null>): Col | null {
  const ws = spots.filter((w): w is Win => !!w);
  const sum = ws.reduce((a, w) => a + w.size, 0);
  return ws.length ? { id: uid(), size, windows: ws.map((w) => ({ ...w, size: (w.size / sum) * 100 })) } : null;
}

/**
 * The standard layout: how a project with nothing saved opens. Three columns, seven
 * spots, the list-like windows in ready-made groups: Conversation over the Inbox group; Terminal over the Watch group;
 * the Plan, Code and Web groups. Kinds this build lacks are left out.
 */
export function defaultLayout(): Layout {
  if (roleLayout() === 'guide') return presetLayout('guide'); // the role the person chose (win/windowFilter.ts); a saved layout never comes here
  const cols = [
    spotCol(36, [win('conversation', 62), groupSpot('inbox', 38)]),
    spotCol(32, [win('terminal', 58), groupSpot('watch', 42, 'activity')]),
    spotCol(32, [groupSpot('plan', 34, 'todo'), groupSpot('code', 33, 'changes'), groupSpot('web', 33, 'preview')]),
  ].filter((c): c is Col => !!c);
  const sum = cols.reduce((a, c) => a + c.size, 0);
  return { cols: cols.map((c) => ({ ...c, size: (c.size / sum) * 100 })) };
}

/**
 * The simple starting layout of the "Guide me" role: the Conversation over the Terminal (kept for every role), then
 * Preview and the Plan, each in its ready-made group. Only for a project with nothing saved; any saved layout is untouched, and
 * every other window is one click away in Add window.
 */
export function presetLayout(role: 'guide'): Layout {
  void role;
  const allow = roleViewNow().windows; // the groups bring in only windows the role's own list offers
  const cols = [
    spotCol(46, [win('conversation', 64), win('terminal', 36)]),
    spotCol(30, [groupSpot('web', 100, 'preview', allow)]),
    spotCol(24, [groupSpot('plan', 100, 'todo', allow)]),
  ].filter((c): c is Col => !!c);
  const sum = cols.reduce((a, c) => a + c.size, 0);
  return { cols: cols.map((c) => ({ ...c, size: (c.size / sum) * 100 })) };
}

/** The layout before window groups: 4 across × 2 tall. The Layout picker's Classic 4 × 2. */
export function classicLayout(): Layout {
  const col = (size: number, top: ViewKind, bottom: ViewKind, split = 60): Col => ({ id: uid(), size, windows: [win(top, split), win(bottom, 100 - split)] });
  return { cols: [col(30, 'conversation', 'changes', 65), col(28, 'terminal', 'activity', 60), col(20, 'status', 'todo', 50), col(22, 'preview', 'files', 55)] };
}

/** An interview's worksheet: the Interview window wide on the left, the conversation and terminal beside it. */
export function interviewLayout(): Layout {
  return { cols: [{ id: uid(), size: 62, windows: [win('interview', 100)] }, { id: uid(), size: 38, windows: [win('conversation', 60), win('terminal', 40)] }] };
}

/** Nothing on it: how a screen starts for a project with nothing saved for it (the owner's answer Q1). */
export function emptyLayout(): Layout { return { cols: [] }; }

/** Fresh ids so one saved layout can be used by several worksheets at once: every window of a group too, the one in front kept in front. */
export function cloneLayout(l: Layout): Layout {
  const fresh = <T extends Win>(w: T): T => {
    if (!isGroup(w)) return { ...w, id: uid() };
    const shown = frontOf(w).id;
    const ms = membersOf(w).map((m) => ({ ...m, id: uid(), was: m.id }));
    return withMembers(w, ms.map(({ was: _was, ...m }) => m), ms.find((m) => m.was === shown)?.id) as T;
  };
  return {
    cols: l.cols.map((c) => ({ ...c, id: uid(), windows: c.windows.map(fresh) })),
    ...(l.floats?.length ? { floats: l.floats.map(fresh) } : {}),
  };
}

/** What a window kind's name can look like, known to this build or not. */
const KIND = /^[a-z][a-z0-9-]{0,39}$/;
/**
 * A window of a kind this build doesn't know counts too: a newer CodeWorks added the kind, and saved a layout with it
 * that a device not reloaded yet, or a build rolled back to, reads. Dropping it (or, docked, the whole layout) had the
 * default layout saved over the project's own about a second later; kept, it shows a note (views.tsx NewerWindow) and
 * is saved back as it was.
 */
const validWin = (w: Win) => !!w && typeof w.view === 'string' && (Object.hasOwn(VIEWS, w.view) || KIND.test(w.view));

/**
 * A saved spot's tabs made safe (window groups): the tabs that are windows (validWin, an id of their own) stay, a text
 * size that isn't a positive number becomes 1, and `front` stays only when it names one of them. A spot without the keys
 * comes back as the very same object, so a layout from before groups loads exactly as it was saved; bad tabs never
 * make the layout itself unreadable.
 */
function cleanSpot<T extends Win>(w: T): T {
  if (!w || typeof w !== 'object' || (!('tabs' in w) && !('front' in w))) return w;
  const seen = new Set([w.id]);
  const tabs = (Array.isArray(w.tabs) ? w.tabs : []).filter((t) => {
    if (!t || typeof t !== 'object' || typeof t.id !== 'string' || !t.id || seen.has(t.id) || !validWin(t as Win)) return false;
    seen.add(t.id);
    return true;
  }).map((t) => (typeof t.scale === 'number' && Number.isFinite(t.scale) && t.scale > 0 ? t : { ...t, scale: 1 }));
  const { tabs: _tabs, front, ...rest } = w;
  const keepFront = typeof front === 'string' && tabs.some((t) => t.id === front);
  return { ...rest, ...(tabs.length ? { tabs } : {}), ...(keepFront ? { front } : {}) } as T;
}
/** A saved size fraction: finite and in (0, 1]. */
const fraction = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1;
/**
 * A spot's window-control state made safe (Windows 11 windows): `max` and `min` stay only when exactly true, `snapped`
 * only with a usable w and h; a docked spot has no `min` or `snapped`, and `max` only when `maxFree` says no docked spot
 * before it took it. A spot without the keys comes back as the very same object.
 */
function cleanFlags<T extends Win>(w: T, docked: boolean, maxFree: { v: boolean }): T {
  if (!w || typeof w !== 'object' || (!('max' in w) && !('min' in w) && !('snapped' in w))) return w;
  const { max, min, snapped, ...rest } = w as T & { min?: unknown; snapped?: { w?: unknown; h?: unknown } };
  const keepMax = max === true && (!docked || maxFree.v);
  if (keepMax && docked) maxFree.v = false;
  const snap = !docked && snapped && typeof snapped === 'object' && fraction(snapped.w) && fraction(snapped.h) ? { w: snapped.w, h: snapped.h } : null;
  return { ...rest, ...(keepMax ? { max: true } : {}), ...(!docked && min === true ? { min: true } : {}), ...(snap ? { snapped: snap } : {}) } as T;
}
/** A column with its spots made safe (cleanSpot, cleanFlags); unchanged, the same object. */
function cleanCol<C extends { windows: Win[] }>(c: C, maxFree: { v: boolean } = { v: true }): C {
  const ws = c.windows.map((w) => cleanFlags(cleanSpot(w), true, maxFree));
  return ws.every((w, i) => w === c.windows[i]) ? c : { ...c, windows: ws };
}

/** A window kind's name and header colour; a kind this build doesn't know (see validWin) gets a grey header. */
export function viewInfo(kind: string): { label: string; color: string } {
  if (!viewInEdition(kind)) return { label: 'Not in this edition', color: '#6b7280' };
  return Object.hasOwn(VIEWS, kind) ? VIEWS[kind as ViewKind] : { label: 'Needs a newer CodeWorks', color: '#6b7280' };
}

/** Accept a saved layout in either shape; row layouts (older saves) are transposed into columns. */
export function normalizeLayout(x: unknown): Layout | null {
  const l = x as { cols?: Col[]; rows?: LegacyRow[] };
  if (l && Array.isArray(l.cols) && l.cols.every((c) => Array.isArray(c.windows) && c.windows.every(validWin))) {
    const fl = (l as Layout).floats;
    const floats = Array.isArray(fl) ? fl.filter((f) => validWin(f) && [f.x, f.y, f.w, f.h].every((n) => typeof n === 'number' && Number.isFinite(n))) : [];
    const maxFree = { v: true }; // one docked window maximized at most: the first keeps it
    return { cols: l.cols.map((c) => cleanCol(c, maxFree)), ...(floats.length ? { floats: floats.map((f) => cleanFlags(cleanSpot(f), false, maxFree)) } : {}) };
  }
  if (l && Array.isArray(l.rows) && l.rows.every((r) => Array.isArray(r.windows) && r.windows.every(validWin))) {
    const width = Math.max(...l.rows.map((r) => r.windows.length));
    const cols: Col[] = [];
    for (let i = 0; i < width; i++) {
      const ws = l.rows.map((r) => (r.windows[i] ? cleanSpot({ ...r.windows[i], size: r.size }) : null)).filter(Boolean) as Win[];
      if (ws.length) cols.push({ id: uid(), size: l.rows[0].windows[i]?.size ?? 100 / width, windows: ws });
    }
    return { cols };
  }
  return null;
}
export function isLayout(x: unknown): x is Layout { return normalizeLayout(x) !== null; }

/** A layout template's parts for the extra screens, by screen number. */
export type TemplateScreens = Partial<Record<'2' | '3', Layout>>;
/**
 * A saved layout template: main's layout, plus what each extra screen shows. A screen the template has no part for
 * is left as it is when it is applied (the owner's answer Q2). Older builds read it through normalizeLayout, which keeps
 * only main's part.
 */
export interface Template extends Layout { screens?: TemplateScreens; /** The Projector layout: applying it presents the session, it never becomes the project's layout. */ present?: boolean }

/** A template's part for screen n, or null when it has none (or isn't a template). */
export function templateScreen(t: unknown, n: Extra): Layout | null {
  const parts = (t as Template | null | undefined)?.screens;
  if (!parts || typeof parts !== 'object' || Array.isArray(parts)) return null;
  return normalizeLayout(parts[`${n}`]);
}

/** Main's layout with the extra screens' parts, as a template (no `screens` key when there are none). */
export function withScreens(main: Layout, screens: TemplateScreens): Template {
  const { screens: _old, ...base } = main as Template;
  const parts: TemplateScreens = {};
  for (const k of ['2', '3'] as const) if (screens[k]) parts[k] = screens[k];
  return Object.keys(parts).length ? { ...base, screens: parts } : base;
}

export interface Sheet {
  sessionId: string; tmux?: string; cwd: string; layout: Layout; activeWin?: string; /** when this tab was opened (ms) */ openedAt?: number;
  /** An interview's own layout: changes to it are not saved as the project's layout (the next session there opens as usual). */
  ownLayout?: boolean;
  /** Main in a browser that has never had a screen: the windows shown here from the screens' rows (borrowFromScreens), left out of main's row. */
  borrowed?: string[];
  /**
   * Main couldn't read the project's row when it opened this (CodeWorks restarting, a blip, a lapsed login): the layout
   * it opened with instead. Nothing is saved over the row until the row has been read (rereadLater, settle).
   */
  fallback?: Layout;
  /** A fallback the owner changed: when he last did (tick), to tell whether a save of its project made since is newer (settle). */
  changedAt?: number;
}

interface WorkbookState {
  sheets: Sheet[];
  active: string | null; // sessionId of the active worksheet
  templates: Record<string, Template>;
  defaultName: string | null;
  /** `activate: false` adds the worksheet without switching to it (a screen catching up with main). */
  open(s: { sessionId: string; tmux?: string; cwd: string; interview?: boolean }, opts?: { activate?: boolean }): Promise<void>;
  closeSheet(sessionId: string): void;
  setActive(sessionId: string): void;
  update(sessionId: string, fn: (l: Layout) => Layout): void;
  /**
   * Make a window the active one. A minimized window comes back. With `reveal` (the default: Send to, file links, the Dev
   * Console, Browser requests, a window landing from another screen) it is also brought into view: a docked one is no
   * longer covered by another maximized window, a floating one comes in front of the other floats. A click or Tab into a
   * window passes `reveal: false`, which never restores another window.
   */
  setActiveWin(sessionId: string, winId: string, opts?: { reveal?: boolean }): void;
  loadTemplates(): Promise<void>;
}

/** The project folder a session belongs to (layouts are remembered per project, not per subfolder Claude cd'd into). */
export function projectFolder(cwd: string): string {
  const ps = useApp.getState().projects;
  return ps.find((p) => cwd === p.path || cwd.startsWith(p.path + '/'))?.path ?? cwd;
}

const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Saves still waiting out the debounce, by folder (flushSaves sends them when the page goes away). */
const pending = new Map<string, { folder: string; layout: Layout }>();
/**
 * Two layouts the same but for which tab of each group is in front. A fallback isn't saved over the project's row for
 * that alone: bringing a hidden tab to the front is also what a file link, Send to or a Browser request does by itself.
 */
const sameShape = (a: Layout, b: Layout): boolean => {
  const noFront = (k: string, v: unknown) => (k === 'front' ? undefined : v);
  return JSON.stringify(a, noFront) === JSON.stringify(b, noFront);
};
/** When this window last asked to save each folder's row (tick): a fallback changed before that isn't saved over it (settle). */
const queued = new Map<string, number>();
/** Now, as a number that never repeats or goes back (Date.now() can do both), so of two changes the later one is known. */
let ticked = 0;
const tick = () => (ticked = Math.max(ticked + 1, Date.now()));
/** Saves sent and not answered yet (afterSaves waits for them too). */
const inFlight = new Set<Promise<void>>();
function sendSave({ folder, layout }: { folder: string; layout: Layout }, keepalive = false): Promise<void> {
  const sent = api('/api/layouts', { method: 'PUT', body: { folder, layout, ...(SCREEN > 1 ? { screen: SCREEN } : {}) }, keepalive }).then(() => undefined, () => undefined);
  inFlight.add(sent);
  void sent.then(() => inFlight.delete(sent));
  return sent;
}

/** A worksheet's layout as its row keeps it: without the windows main only borrowed from the screens' rows, docked or not. */
function rowLayout(sheet: Sheet): Layout {
  const ids = new Set(sheet.borrowed);
  if (!ids.size) return sheet.layout;
  return winsOf(sheet.layout).filter((w) => ids.has(w.id)).reduce((l, w) => removeWin(l, w.id).layout, sheet.layout);
}

/**
 * Remember the layout for the session's project folder (debounced): that is how the next session there opens. Each
 * window saves only its own row (main `layout:<folder>`, Screen N `layout@N:<folder>`), so two never write the same one.
 */
function persist(sheet: Sheet) {
  // A fallback would replace the project's row before that row was ever read (its first change, even the panels
  // stating their sizes as they mount).
  if (sheet.ownLayout || sheet.fallback) return;
  const folder = sheet.cwd;
  clearTimeout(saveTimers.get(folder));
  pending.set(folder, { folder, layout: rowLayout(sheet) });
  queued.set(folder, tick());
  saveTimers.set(folder, setTimeout(() => {
    saveTimers.delete(folder);
    const p = pending.get(folder);
    pending.delete(folder);
    if (p) void sendSave(p);
  }, 800));
}

/**
 * Send the saves still waiting now, as requests that outlive the page (it is closing or reloading). Returns them, each
 * settling once answered (none when nothing was waiting); see afterSaves.
 */
export function flushSaves(): Array<Promise<void>> {
  for (const t of saveTimers.values()) clearTimeout(t);
  saveTimers.clear();
  const sent = [...pending.values()].map((p) => sendSave(p, true));
  pending.clear();
  return sent;
}
window.addEventListener('pagehide', () => { flushSaves(); });

/**
 * Run `fn` (this page closing or reloading itself) once the saves still waiting are sent and every save is answered,
 * at most `ms` later; at once when there are none. pagehide can't be counted on for them there: Chromium gives a page
 * that closes itself no pagehide, and drops a request sent as the page goes when a service worker controls it
 * (CodeWorks has one, sw.js), keepalive or not.
 */
export function afterSaves(fn: () => void, ms = 2_000) {
  flushSaves();
  const saves = [...inFlight];
  if (!saves.length) { fn(); return; }
  let done = false;
  const once = () => { if (!done) { done = true; fn(); } };
  void Promise.all(saves).then(once);
  setTimeout(once, ms);
}

/** Each window keeps its own open worksheets in this tab's storage: main its tabs, Screen N its layouts of them. */
const KEY_SHEETS = SCREEN === 1 ? 'cw-sheets' : `cw-sheets@${SCREEN}`;
const KEY_ACTIVE = SCREEN === 1 ? 'cw-sheet-active' : `cw-sheet-active@${SCREEN}`;

const readOpen = (): Sheet[] => {
  try {
    return (JSON.parse(sessionStorage.getItem(KEY_SHEETS) ?? '[]') as Sheet[]).map((sh) => ({ ...sh, layout: normalizeLayout(sh.layout) ?? (SCREEN === 1 ? defaultLayout() : emptyLayout()) }));
  } catch { return []; }
};

/** GET /api/layouts?folder=: this window's row, every extra screen's row (null when none; no `screens` from a server before them), the templates. */
interface LayoutsReply { layout: unknown; screens?: Partial<Record<'2' | '3', unknown>>; templates: Record<string, Template>; defaultName: string | null }

/** Where placement.ts remembers this browser's extra screens (localStorage, per browser and origin). */
const SCREENS_KEY = 'cw-screens';
/** Has this browser ever had an extra screen? Opening one writes it down (placement.ts), and nothing clears it. */
function hadScreens(): boolean {
  try {
    const v = JSON.parse(localStorage.getItem(SCREENS_KEY) ?? 'null') as Record<string, unknown> | null;
    return !!v && typeof v === 'object' && EXTRA.some((n) => !!v[n] && typeof v[n] === 'object');
  } catch { return false; }
}

/**
 * Main in a browser that has never had a screen (another PC, the laptop, the tablet): the windows another PC shows of
 * this project on its screens, as each screen would open it (its row, else the startup default's part for it), added
 * floating where main has no window of their kind. Otherwise a Conversation or Terminal moved to Screen 2 there would
 * be missing here, and adding it back would save it into main's row, so that PC would show it on main and on Screen 2.
 * Returns the layout and the borrowed windows' ids, which are never saved into main's row (rowLayout).
 */
function borrowFromScreens(main: Layout, screens: LayoutsReply['screens'], fromDefault: unknown): { layout: Layout; ids: string[] } {
  let layout = main;
  const ids: string[] = [];
  if (!screens || typeof screens !== 'object') return { layout, ids }; // a server from before screens
  const have = new Set(winsOf(main).map((w) => w.view));
  for (const n of EXTRA) {
    const part = normalizeLayout(screens[`${n}`]) ?? templateScreen(fromDefault, n);
    for (const w of part ? winsOf(part) : []) {
      if (have.has(w.view)) continue;
      have.add(w.view);
      const b: Win = { ...newWin(w.view), scale: Number.isFinite(w.scale) && w.scale > 0 ? w.scale : 1 };
      layout = addFloating(layout, b);
      ids.push(b.id);
    }
  }
  return { layout, ids };
}

/**
 * Main's layout of a project from the layouts reply (null: no answer): the folder's row, else the startup default's
 * main part, else the standard layout (defaultLayout), with fresh ids; and the windows it borrows from the screens' rows (borrowFromScreens).
 */
function mainLayout(r: LayoutsReply | null): { layout: Layout; borrowed: string[] } {
  const fromDefault = r?.defaultName ? r.templates[r.defaultName] : null;
  const layout = cloneLayout((r ? normalizeLayout(r.layout) : null) ?? normalizeLayout(fromDefault) ?? defaultLayout());
  // A browser with screens shows their windows on them (or main's chip offers them); one without borrows them.
  if (!r || hadScreens()) return { layout, borrowed: [] };
  const b = borrowFromScreens(layout, r.screens, fromDefault);
  return { layout: b.layout, borrowed: b.ids };
}

export const useWorkbook = create<WorkbookState>((set, get) => ({
  sheets: readOpen(),
  active: sessionStorage.getItem(KEY_ACTIVE),
  templates: {},
  defaultName: null,
  open: async ({ interview: isInterview, ...s }, opts = {}) => {
    // Main works out the session's project folder; a screen is given main's (its sheet.cwd), so both key the same rows.
    if (SCREEN === 1) s = { ...s, cwd: projectFolder(s.cwd) };
    const activate = opts.activate !== false;
    // Already open: only update it. Checked again after the wait below, since another open() of the same session can
    // finish in the meantime (that must not add a second tab).
    const refresh = () => {
      const existing = get().sheets.find((x) => x.sessionId === s.sessionId);
      if (!existing) return false;
      if (s.tmux && existing.tmux !== s.tmux) get().update(s.sessionId, (l) => l);
      set({ sheets: get().sheets.map((x) => (x.sessionId === s.sessionId ? { ...x, tmux: s.tmux ?? x.tmux } : x)) });
      if (activate) get().setActive(s.sessionId);
      return true;
    };
    if (refresh()) return;
    const r = await api<LayoutsReply>(`/api/layouts?folder=${encodeURIComponent(s.cwd)}${SCREEN > 1 ? `&screen=${SCREEN}` : ''}`).catch(() => null);
    if (refresh()) return;
    // An interview opens with the Interview window, whatever the project's saved layout is; its screens start empty.
    const interview = isInterview ?? !!useApp.getState().sessions.find((x) => x.id === s.sessionId)?.interview;
    let layout: Layout, activeWin: string | undefined, borrowed: string[] = [];
    if (SCREEN === 1) {
      if (interview) layout = interviewLayout(); else ({ layout, borrowed } = mainLayout(r));
      activeWin = layout.cols[0]?.windows[0]?.id;
    } else {
      // No answer from the server (CodeWorks restarting, a blip, a lapsed login): no worksheet, rather than an empty one
      // that its first change would save over this screen's row. Main's next follow, or its retry, opens it.
      if (!r && !interview) return;
      const fromFolder = r ? normalizeLayout(r.layout) : null;
      const fromDefault = r?.defaultName ? r.templates[r.defaultName] : null;
      // Nothing saved for this screen: the startup default template's part for it, else empty (the owner's answer Q1).
      layout = interview ? emptyLayout() : cloneLayout(fromFolder ?? templateScreen(fromDefault, SCREEN) ?? emptyLayout());
      activeWin = layout.cols[0]?.windows[0]?.id ?? layout.floats?.[0]?.id;
    }
    // No answer in main: it still shows the session (the owner must see its tab), in the standard layout for now, marked so it
    // is never saved over the project's row. The row is read again in the background and put in (settle).
    const fallback = SCREEN === 1 && !r && !interview;
    const sheet: Sheet = { ...s, layout, activeWin, openedAt: Date.now(), ...(interview ? { ownLayout: true } : {}), ...(borrowed.length ? { borrowed } : {}), ...(fallback ? { fallback: layout } : {}) };
    set({ sheets: [...get().sheets, sheet], templates: r?.templates ?? get().templates, defaultName: r?.defaultName ?? get().defaultName });
    if (fallback) rereadLater();
    if (activate) get().setActive(s.sessionId);
  },
  closeSheet: (sessionId) => {
    const sheets = get().sheets.filter((x) => x.sessionId !== sessionId);
    set({ sheets, active: get().active === sessionId ? sheets[sheets.length - 1]?.sessionId ?? null : get().active });
  },
  setActive: (sessionId) => set({ active: sessionId }),
  update: (sessionId, fn) => {
    let moved: [Layout, Layout] | null = null;
    set({ sheets: get().sheets.map((x) => {
      if (x.sessionId !== sessionId) return x;
      const layout = fn(x.layout);
      if (layout !== x.layout) moved = [x.layout, layout];
      // A fallback notes when the owner changed it; the panels stating the same sizes again (a tab shown again) is no change,
      // and nor is another tab of a group coming to the front (setActiveWin does that on its own: a file link, Send to).
      const nx = { ...x, layout, ...(x.fallback && !sameShape(layout, x.layout) ? { changedAt: tick() } : {}) };
      persist(nx);
      return nx;
    }) });
    // A floating spot renamed by this change (its first tab closed, torn out or moved) keeps its place in the stack.
    const mv = moved as [Layout, Layout] | null;
    if (mv) followSpots(sessionId, mv[0], mv[1]);
  },
  setActiveWin: (sessionId, winId, opts = {}) => {
    // Window use: a window brought to the front is "touched". Not when an add is doing it (the add counted itself).
    if (useWatcher && !quiet) {
      const sh = get().sheets.find((x) => x.sessionId === sessionId);
      const w = sh && winsOf(sh.layout).find((x) => x.id === winId);
      if (sh && w) seenUse(w.view, 'front', sh.cwd);
    }
    // A window in a group's hidden tab comes to the front too, saved with the layout (a restart shows that tab in front):
    // Send to, opening a file, the Dev Console or a Browser request asking for a window bring it out this way.
    const at = get().sheets.find((x) => x.sessionId === sessionId);
    const found = at ? spotOf(at.layout, winId) : null;
    const spot = found?.spot;
    const reveal = opts.reveal !== false;
    if (spot) {
      const sid = spot.id;
      const front = isGroup(spot) && frontOf(spot).id !== winId;
      const minimized = found.float && (spot as { min?: true }).min === true;
      // Covered: a docked window under another docked one maximized, or under a maximized float showing (a minimized
      // one covers nothing).
      const covered = reveal && !found.float && (at!.layout.cols.some((c) => c.windows.some((w) => w.max && w.id !== sid)) || floatsOf(at!.layout).some((f) => f.max && f.min !== true));
      // One change (one save) for all of it.
      if (front || minimized || covered) get().update(sessionId, (l) => revealIn(front ? setFront(l, winId) : l, sid, minimized, covered));
      if (found.float && (reveal || minimized)) bringToFront(sessionId, sid);
    }
    set({ sheets: get().sheets.map((x) => (x.sessionId === sessionId ? { ...x, activeWin: winId } : x)) });
  },
  loadTemplates: async () => {
    const r = await api<{ templates: Record<string, Template>; defaultName: string | null }>('/api/layouts').catch(() => null);
    if (r) set({ templates: r.templates, defaultName: r.defaultName });
  },
}));

/**
 * A window brought into view (setActiveWin): a minimized float back (`unmin`); a covered docked one (`uncover`) with no
 * other docked window maximized and no float showing maximized (a minimized float keeps its max for when it comes
 * back). The spot is found again by any of its windows' ids.
 */
function revealIn(l: Layout, spotId: string, unmin: boolean, uncover: boolean): Layout {
  const ids = new Set(membersOf(spotOf(l, spotId)?.spot ?? { id: spotId, view: 'files', size: 0, scale: 1 }).map((m) => m.id));
  const mine = (w: Win) => membersOf(w).some((m) => ids.has(m.id));
  const drop = <T extends Win>(w: T, k: 'max' | 'min'): T => { if (!(k in w)) return w; const c = { ...w } as Record<string, unknown>; delete c[k]; return c as T; };
  const floats = floatsOf(l);
  return {
    cols: uncover ? l.cols.map((c) => (c.windows.some((w) => w.max && !mine(w)) ? { ...c, windows: c.windows.map((w) => (mine(w) ? w : drop(w, 'max'))) } : c)) : l.cols,
    ...(floats.length ? { floats: floats.map((f) => { let g = f; if (unmin && mine(g)) g = drop(g, 'min'); if (uncover && g.max && g.min !== true) g = drop(g, 'max'); return g; }) } : {}),
  };
}

useWorkbook.subscribe((s) => {
  try {
    sessionStorage.setItem(KEY_SHEETS, JSON.stringify(s.sheets));
    if (s.active) sessionStorage.setItem(KEY_ACTIVE, s.active); else sessionStorage.removeItem(KEY_ACTIVE);
  } catch { /* storage full or blocked */ }
});

// e2e hook only (as __cwStore): the specs read and set the worksheets of a test copy.
try { if (localStorage.getItem('cw-e2e') === '1') (window as unknown as Record<string, unknown>).__cwWorkbook = useWorkbook; } catch { /* no storage */ }

export const newWin = (view: ViewKind): Win => win(view, 33);

/* ---- window use ---- */

/**
 * How a window came to be used: added from a menu or by a command (hand), as a tab of a ready-made group (group), added because a
 * link or a file asked for it (link), or brought to the front (front). Restoring a saved layout, the standard layout and a
 * window moving between screens add nothing: they do not pass through the functions below.
 */
export type WindowUseHow = 'hand' | 'group' | 'link' | 'front';
/** What the counter is told: the kind and how, and the project folder (only so the front count can be limited per project; it is never sent anywhere). */
export interface WindowUseEvent { kind: ViewKind; how: WindowUseHow; project: string }
let useWatcher: ((e: WindowUseEvent) => void) | null = null;
/** > 0 while an add brings its own window to the front, so the add and the front are not both counted. */
let quiet = 0;
/**
 * Lets the Window use feature hear which windows are added and used (web/src/features/window-use/). One listener at a time; the
 * returned function takes it away (the feature is off: nothing is heard). A listener that throws never stops a window opening.
 */
export function watchWindowUse(fn: (e: WindowUseEvent) => void): () => void {
  useWatcher = fn;
  return () => { if (useWatcher === fn) useWatcher = null; };
}
function seenUse(kind: ViewKind, how: WindowUseHow, cwd: string) {
  if (!useWatcher) return; // nothing listens (the feature is off): nothing is worked out
  // The project is worked out here, inside the catch: a sheet saved without a folder must not stop an add or a front.
  try { useWatcher({ kind, how, project: projectFolder(cwd) }); } catch { /* counting never gets in the way of opening a window */ }
}
/**
 * Bring a window forward without counting it as "brought to the front": as part of an add (counted once, as the add), and when a
 * window is moved onto this screen (a move is not use).
 */
export function frontQuietly(sessionId: string, winId: string) {
  quiet++;
  try { useWorkbook.getState().setActiveWin(sessionId, winId); } finally { quiet--; }
}

/** The worksheet this window shows: the active one, else the first (as the Workbook page does). */
export function activeSheet(): Sheet | undefined {
  const { sheets, active } = useWorkbook.getState();
  return sheets.find((x) => x.sessionId === active) ?? sheets[0];
}

/**
 * Add a window of this kind to a session's worksheet. It floats in the middle, in front; the owner drags it to where he
 * wants it docked. Returns its id, or null when this window has no worksheet for that session.
 */
export function addWindowTo(sessionId: string, view: ViewKind, how: 'hand' | 'link' = 'hand'): string | null {
  const wb = useWorkbook.getState();
  const sheet = wb.sheets.find((x) => x.sessionId === sessionId);
  if (!sheet) return null;
  const w = newWin(view);
  wb.update(sessionId, (l) => addFloating(l, w));
  seenUse(view, how, sheet.cwd);
  frontQuietly(sessionId, w.id);
  return w.id;
}

/**
 * Add a ready-made window group (groups.ts, by its key) to a session's worksheet: one spot holding its kinds as tabs,
 * floating in front like a single window (addWindowTo), its front tab the active window. Returns that tab's id, or null
 * when this window has no worksheet for that session, or the group is unknown or has no kind this build shows.
 */
export function addGroupTo(sessionId: string, key: string): string | null {
  const wb = useWorkbook.getState();
  const sheet = wb.sheets.find((x) => x.sessionId === sessionId);
  if (!sheet) return null;
  const g = groupByKey(key);
  const kinds = g ? groupKinds(g) : [];
  if (!g || !kinds.length) return null;
  let frontId = '';
  wb.update(sessionId, (l) => { const r = addGroup(l, kinds, groupFront(g)); frontId = r.frontId; return r.layout; });
  if (!frontId) return null;
  for (const kind of kinds) seenUse(kind, 'group', sheet.cwd);
  frontQuietly(sessionId, frontId);
  return frontId;
}

/**
 * /clear keeps Claude running in the same pane under a new session id: re-point that worksheet (layout, draft, float
 * stack and Minimized bar order kept).
 * Used by the hub's `rebind` (in every window) and by a screen following main; a repeat changes nothing.
 */
export function rebindSheet(from: string, to: string, tmux?: string) {
  const st = useWorkbook.getState();
  if (!st.sheets.some((x) => x.sessionId === from) || st.sheets.some((x) => x.sessionId === to)) return;
  try { const d = localStorage.getItem(`cw-draft:${from}`); if (d) { localStorage.setItem(`cw-draft:${to}`, d); localStorage.removeItem(`cw-draft:${from}`); } } catch { /* blocked */ }
  useWorkbook.setState({
    sheets: st.sheets.map((x) => (x.sessionId === from ? { ...x, sessionId: to, tmux: tmux ?? x.tmux } : x)),
    active: st.active === from ? to : st.active,
  });
  // The order the floats stack in and the chips' order (kept in memory only) stay with the worksheet.
  renameSession(from, to);
}

window.addEventListener('cw-rebind', (ev) => {
  const { from, to, tmux } = (ev as CustomEvent<{ from: string; to: string; tmux: string }>).detail;
  rebindSheet(from, to, tmux);
});

/**
 * This browser now has screens: the windows main borrowed become its own, saved with its layout (the worksheet in front
 * last, so its layout is its project's). A screen opening a session leaves out the kinds main shows and saves its row
 * without them (screens/follow.ts), so they would otherwise be in neither row.
 */
function adoptBorrowed() {
  const { sheets } = useWorkbook.getState();
  if (!sheets.some((x) => x.borrowed)) return;
  const shown = sheets.filter((x) => winsOf(x.layout).some((w) => x.borrowed?.includes(w.id)));
  useWorkbook.setState({ sheets: sheets.map((x) => { if (!x.borrowed) return x; const { borrowed: _gone, ...own } = x; return own; }) });
  const front = activeSheet()?.sessionId;
  for (const x of [...shown.filter((y) => y.sessionId !== front), ...shown.filter((y) => y.sessionId === front)]) useWorkbook.getState().update(x.sessionId, (l) => l);
}

/** A project row main couldn't read is read again after this, then after twice as long each time it still can't be, up to REREAD_MAX_MS. */
const REREAD_MS = 2_000;
// Kept short: CodeWorks may be back before its hub reconnects (the hub waits at most 5 s between tries, and tries at
// once when the network or the tab comes back), and every second the fallback shows invites a change that would then be
// saved over the row.
const REREAD_MAX_MS = 5_000;
/**
 * A read not answered by then is given up, and counts as failed: api() has no time limit of its own, and Apache waits
 * up to an hour for CodeWorks, so one stuck read would hold up every read after it.
 */
const REREAD_LIMIT_MS = 15_000;
let rereadTimer: ReturnType<typeof setTimeout> | undefined;
/** The read under way (aborting it gives it up). */
let reading: AbortController | null = null;
let rereadTries = 0;

/**
 * Read the rows of main's worksheets still showing their fallback again, after the wait; while any is open, again and
 * again, each wait longer. A lapsed login answers 401: api() puts the sign-in over the app (which stays as it is under
 * it, and a 401 answered after the password doesn't bring the sign-in back), and after the password the hub connects
 * again, which reads the rows at once (rereadNow).
 */
function rereadLater() {
  if (rereadTimer !== undefined || reading) return;
  rereadTimer = setTimeout(() => { rereadTimer = undefined; void reread(); }, Math.min(REREAD_MAX_MS, REREAD_MS * 2 ** rereadTries));
}

/** CodeWorks can be reached again: read now, not after the rest of the wait, which starts over. A read still out is given up. */
function rereadNow() {
  clearTimeout(rereadTimer);
  rereadTimer = undefined;
  rereadTries = 0;
  reading?.abort();
  reading = null;
  void reread();
}

async function reread() {
  const folders = [...new Set(useWorkbook.getState().sheets.filter((x) => x.fallback).map((x) => x.cwd))];
  if (!folders.length) { rereadTries = 0; return; }
  const ac = new AbortController();
  reading = ac;
  const limit = setTimeout(() => ac.abort(), REREAD_LIMIT_MS);
  const replies = await Promise.all(folders.map((f) => api<LayoutsReply>(`/api/layouts?folder=${encodeURIComponent(f)}`, { signal: ac.signal }).catch(() => null)));
  clearTimeout(limit);
  if (reading !== ac) return; // given up for a newer read (rereadNow)
  reading = null;
  replies.forEach((r, i) => { if (r) settle(folders[i], r); });
  if (!useWorkbook.getState().sheets.some((x) => x.fallback)) { rereadTries = 0; return; }
  rereadTries++;
  rereadLater();
}

/**
 * The windows on this page holding work that lives nowhere else: the Files editor with unsaved edits, and a question card
 * with an answer begun and not sent, mark themselves data-unsaved (Move to reads it too).
 */
function unsavedWins(): Set<string | null> {
  return new Set([...document.querySelectorAll('[data-unsaved="true"]')].map((el) => el.closest('[data-win-id]')?.getAttribute('data-win-id') ?? null));
}

/**
 * A project's row, read at last: main's worksheets of that folder still showing their fallback get what open() would
 * have built from it, and save nothing (it is the row). One the owner changed meanwhile keeps what he sees, and saves as
 * usual from now on, that change first unless this window saved the row after it.
 */
function settle(folder: string, r: LayoutsReply) {
  const changed: Array<{ sheet: Sheet; at: number }> = [];
  const unsaved = unsavedWins();
  useWorkbook.setState({
    sheets: useWorkbook.getState().sheets.map((x) => {
      if (!x.fallback || x.cwd !== folder) return x;
      const { fallback, changedAt, ...sheet } = x;
      // The panels state the same sizes again as they mount, and a hidden tab asked for comes to the front on its own:
      // only a change of his makes it differ.
      if (!sameShape(sheet.layout, fallback)) { changed.push({ sheet, at: changedAt ?? 0 }); return sheet; }
      // Putting the row in remounts every window shown, and unsaved work (the Files editor's edits, a question card's
      // answer not sent yet) would be lost (Move to asks first for the same reason): it stays as it is, still marked, and
      // a later read puts the row in once that work is saved or sent.
      if (winsOf(sheet.layout).some((w) => unsaved.has(w.id))) return x;
      const { layout, borrowed } = mainLayout(r);
      return { ...sheet, layout, activeWin: layout.cols[0]?.windows[0]?.id, ...(borrowed.length ? { borrowed } : {}) };
    }),
  });
  // Only the latest change is saved, and not over a save this window asked for since (another worksheet of the project,
  // that save maybe still waiting to be sent): that one is newer and stays. His next change here saves this one.
  const latest = changed.sort((a, b) => b.at - a.at)[0];
  if (latest && latest.at >= (queued.get(folder) ?? 0)) persist(latest.sheet);
}

if (SCREEN === 1) {
  // A screen writes down where it is as it starts; the browser tells the other windows of this origin (not the writer).
  window.addEventListener('storage', (e) => { if (e.key === SCREENS_KEY && hadScreens()) adoptBorrowed(); });
  if (hadScreens()) adoptBorrowed(); // worksheets this tab kept through a reload
  if (useWorkbook.getState().sheets.some((x) => x.fallback)) rereadLater(); // kept through a reload, their rows still unread
  // The hub connecting again: CodeWorks is back from a restart or a blip, or the owner signed in again (App starts the hub
  // after the password). Rows still unread are read at once.
  useApp.subscribe((s, prev) => { if (s.connected && !prev.connected) rereadNow(); });
}
