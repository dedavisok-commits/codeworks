import { create } from 'zustand';
import { activeSheet, normalizeLayout, useWorkbook, type Layout, type ViewKind } from '../workbook';
import { hasView, winsOf } from '../docking';
import { onMsg, post } from './bus';
import { EXTRA, MS, OWNER_LOCK, SCREEN, screenLock, type Extra, type ScreenMsgBody, type ScreenNo } from './protocol';

/**
 * Who is out there: every window that takes part says which session it shows and its layout of it
 * (`screen-state`), and keeps the others' in `entries`. Moves, routing and Layout › Apply read them; main's chips and
 * Move to read which screens are open.
 */

/**
 * What another window shows: its active session and its layout of it (null for both until it says). `fallback`: main
 * shows that layout only until its project's row has been read (workbook.ts).
 */
export interface ScreenEntry { screen: ScreenNo; sessionId: string | null; layout: Layout | null; fallback?: boolean }
/** Main's worksheet tabs and active session, as a screen follows them. */
export type Follow = Extract<ScreenMsgBody, { t: 'follow' }>;

export interface ScreensState {
  /** BroadcastChannel and Web Locks are here, on a computer. Otherwise there is no screen UI at all. */
  supported: boolean;
  /** This window holds its own lock: main `cw-owner` (it is then the owner), a screen `cw-screen-N`. */
  joined: boolean;
  /** This main window leads the screens. Another main window of this browser waits its turn and takes no part. */
  isOwner: boolean;
  /** The owner's id: this window's own when it is the owner; in a screen, the main window it follows. */
  owner: string | null;
  /** What each other window shows, by screen number (never this window's own). */
  entries: Partial<Record<ScreenNo, ScreenEntry>>;
  /** A screen: main's newest worksheet tabs (null until main has said). */
  follow: Follow | null;
  /** Screens being opened, waiting for their hello. */
  opening: Partial<Record<Extra, boolean>>;
  /** Screens the browser didn't open (no hello in time): a click on their chip opens them. */
  blocked: Extra[];
  /** A screen: main has gone; this screen closes in a few seconds unless main comes back. */
  mainGone: boolean;
  /** A screen: another window already is this screen, so this one closes itself. */
  duplicate: boolean;
}

export const useScreens = create<ScreensState>(() => ({
  supported: false, joined: false, isOwner: false, owner: null, entries: {}, follow: null, opening: {}, blocked: [], mainGone: false, duplicate: false,
}));

// e2e hook only (same gate as the app store's __cwStore).
try { if (localStorage.getItem('cw-e2e') === '1') (window as unknown as Record<string, unknown>).__cwScreens = useScreens; } catch { /* no storage */ }

export const isExtra = (x: unknown): x is Extra => x === 2 || x === 3;
export const isScreenNo = (x: unknown): x is ScreenNo => x === 1 || isExtra(x);

/** Does this window take part: the owner main window, or a screen holding its lock (not a second copy of one)? */
export function participating(): boolean {
  const s = useScreens.getState();
  return s.supported && s.joined && (SCREEN === 1 ? s.isOwner : !s.duplicate);
}

/** Is that window open? This one is. */
export function screenOpen(n: ScreenNo): boolean {
  return n === SCREEN || !!useScreens.getState().entries[n];
}

/** The extra screens that are open, lowest first. */
export function openScreens(): Extra[] {
  return EXTRA.filter((n) => screenOpen(n));
}

const others = () => ([1, 2, 3] as const).filter((n) => n !== SCREEN);

/** The other windows showing this session with this kind of window in it, lowest first. */
export function viewOnScreens(sessionId: string, view: ViewKind): ScreenNo[] {
  const { entries } = useScreens.getState();
  return others().filter((n) => { const e = entries[n]; return e?.sessionId === sessionId && !!e.layout && hasView(e.layout, view); });
}

/**
 * Every kind of window the other windows show for this session (Layout › Apply doesn't add those here). Not those of
 * main's fallback: they go once its row is put in, so a screen that left them out of its own row would lose them
 * (follow.ts openMainTab).
 */
export function viewsElsewhere(sessionId: string): Set<ViewKind> {
  const { entries } = useScreens.getState();
  const out = new Set<ViewKind>();
  for (const n of others()) { const e = entries[n]; if (e?.sessionId === sessionId && e.layout && !e.fallback) for (const w of winsOf(e.layout)) out.add(w.view); }
  return out;
}

/** When each entry was last heard of (a count, not a time), so a lock check that started earlier can't drop it. */
let tick = 0;
const heardAt = new Map<ScreenNo, number>();

function putEntry(e: ScreenEntry) {
  heardAt.set(e.screen, ++tick);
  useScreens.setState((s) => ({ entries: { ...s.entries, [e.screen]: e } }));
}

/** Forget a window (it said goodbye, its lock is gone, or main has gone). */
export function dropEntry(n: ScreenNo) {
  heardAt.delete(n);
  if (!useScreens.getState().entries[n]) return;
  useScreens.setState((s) => { const entries = { ...s.entries }; delete entries[n]; return { entries }; });
}

/**
 * Take part in the registry (section 2.6): say what this window shows whenever that changes, and to every window
 * that says hello or calls the roll (a screen also when main says hello); keep the others' state; every
 * MS.liveness drop the windows whose lock is gone. Returns the function that stops it.
 */
export function startRegistry(): () => void {
  let last = '';
  const announce = (force: boolean) => {
    if (!participating()) return;
    const sh = activeSheet();
    // Main's fallback (its project's row not read yet) says so: requests still go to its windows (viewOnScreens), but a
    // screen doesn't leave their kinds out of its own row (viewsElsewhere).
    const m = { t: 'screen-state', screen: SCREEN, sessionId: sh?.sessionId ?? null, layout: sh?.layout ?? null, ...(sh?.fallback ? { fallback: true } : {}) } as const;
    const sig = JSON.stringify([m.sessionId, m.layout, !!sh?.fallback]);
    if (!force && sig === last) return;
    last = sig;
    post(m);
  };
  const offWb = useWorkbook.subscribe(() => announce(false));
  // Joining (main's owner lock, a screen's own lock) is when the others first hear of it.
  let was = participating();
  const offScreens = useScreens.subscribe(() => { const now = participating(); if (now && !was) announce(true); was = now; });

  const off = onMsg((m) => {
    if (!participating()) return;
    switch (m.t) {
      case 'screen-state':
        if (isScreenNo(m.screen) && m.screen !== SCREEN) putEntry({ screen: m.screen, sessionId: typeof m.sessionId === 'string' ? m.sessionId : null, layout: normalizeLayout(m.layout), ...(m.fallback === true ? { fallback: true } : {}) });
        break;
      case 'screen-hello': {
        const n = m.screen;
        if (!isExtra(n) || n === SCREEN) break;
        if (useScreens.getState().entries[n]) heardAt.set(n, ++tick); else putEntry({ screen: n, sessionId: null, layout: null });
        useScreens.setState((s) => { const opening = { ...s.opening }; delete opening[n]; return { opening, blocked: s.blocked.filter((b) => b !== n) }; });
        announce(true);
        break;
      }
      case 'screen-bye':
        if (isExtra(m.screen) && m.screen !== SCREEN) dropEntry(m.screen);
        break;
      case 'roll-call':
        announce(true);
        break;
      case 'main-hello':
        if (SCREEN > 1) announce(true);
        break;
    }
  });

  let stopped = false;
  const liveness = async () => {
    if (!participating()) return;
    const since = tick;
    let held: Set<string>;
    try { held = new Set(((await navigator.locks.query()).held ?? []).map((l) => l.name ?? '')); } catch { return; }
    if (stopped) return;
    const gone = (n: ScreenNo) => !!useScreens.getState().entries[n] && (heardAt.get(n) ?? 0) <= since;
    for (const n of EXTRA) if (n !== SCREEN && gone(n) && !held.has(screenLock(n))) dropEntry(n);
    if (SCREEN > 1 && gone(1) && !held.has(OWNER_LOCK)) dropEntry(1);
  };
  const timer = setInterval(() => void liveness(), MS.liveness);

  return () => { stopped = true; off(); offWb(); offScreens(); clearInterval(timer); };
}
