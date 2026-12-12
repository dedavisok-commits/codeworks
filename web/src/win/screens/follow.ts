import { api } from '../../lib/api';
import { afterSaves, cloneLayout, normalizeLayout, rebindSheet, useWorkbook } from '../workbook';
import { removeWin, winsOf } from '../docking';
import { onMsg, post, thisWindow } from './bus';
import { dropEntry, participating, useScreens, viewsElsewhere, type Follow } from './registry';
import { correctHere, positionHere, trackHere, writeSaved } from './placement';
import { MS, OWNER_LOCK, SCREEN, screenLock, type Extra, type FollowSheet, type ScreenMsgBody } from './protocol';

/**
 * A screen's side: it follows main's active session, shows its own layout of it,
 * and closes itself when main has gone for good. It holds `cw-screen-N` for its whole life, so a second copy of it
 * (Chrome restored one while main opened another) can't, and closes itself. It also waits in line for `cw-owner`:
 * getting it means main let go (closed or reloading), and it hands it straight back.
 */

/** A second copy of a screen closes itself after this. */
const DUPLICATE_CLOSE_MS = 3_000;
/**
 * A screen that finds its lock taken asks once more after this before counting itself a second copy: under React
 * StrictMode (development) this window's own first start holds it for a moment after it was stopped.
 */
const LOCK_RETRY_MS = 300;
/** Let the new window settle before checking where the browser put it. */
const CORRECT_AFTER_MS = 300;
/** Main's session that couldn't be opened here (its row didn't load: CodeWorks restarting, a network blip) is tried again after this. */
const RETRY_OPEN_MS = 3_000;

export interface Reconciled {
  /** Local worksheets main still has, with main's tmux for them. */
  keep: Array<{ sessionId: string; tmux?: string }>;
  /** Local worksheets main now has under a new session id in the same pane (/clear): layout kept. */
  repoint: Array<{ from: string; to: string; tmux: string }>;
  /** Local worksheets main closed. */
  drop: string[];
}

/** Match this screen's worksheets to main's tabs (pure). */
export function reconcile(local: ReadonlyArray<{ sessionId: string; tmux?: string }>, follow: readonly FollowSheet[]): Reconciled {
  const byId = new Map(follow.map((f) => [f.sessionId, f]));
  const mine = new Set(local.map((l) => l.sessionId));
  const claimed = new Set<string>();
  const out: Reconciled = { keep: [], repoint: [], drop: [] };
  for (const l of local) {
    const f = byId.get(l.sessionId);
    if (f) { out.keep.push({ sessionId: l.sessionId, tmux: f.tmux ?? l.tmux }); continue; }
    const to = l.tmux ? follow.find((x) => x.tmux === l.tmux && !mine.has(x.sessionId) && !claimed.has(x.sessionId)) : undefined;
    if (to?.tmux) { claimed.add(to.sessionId); out.repoint.push({ from: l.sessionId, to: to.sessionId, tmux: to.tmux }); continue; }
    out.drop.push(l.sessionId);
  }
  return out;
}

const hasSheet = (sessionId: string) => useWorkbook.getState().sheets.some((x) => x.sessionId === sessionId);

/** Worksheets this screen is opening from main's tabs, by session: a follow and a move can ask for the same one at once. */
const opening = new Map<string, Promise<void>>();

/**
 * Open main's tab `f` on this screen, not shown yet: laid out from this screen's own row for the project, less the kinds
 * of windows the other windows already show for that session (Layout › Apply's rule). The row can hold one that main's
 * tab still has: that tab was open before the window moved here, and keeps its own layout. The row is then saved
 * without them. Opened once however many ask at the same time; settles once it is here, or couldn't be (no row read).
 */
export function openMainTab(f: FollowSheet): Promise<void> {
  const sid = f.sessionId;
  let p = opening.get(sid);
  if (!p) {
    p = (async () => {
      if (hasSheet(sid)) return;
      await useWorkbook.getState().open({ sessionId: sid, tmux: f.tmux, cwd: f.cwd, interview: f.interview }, { activate: false });
      const sh = useWorkbook.getState().sheets.find((x) => x.sessionId === sid);
      const elsewhere = viewsElsewhere(sid);
      const drop = sh ? winsOf(sh.layout).filter((w) => elsewhere.has(w.view)) : [];
      if (drop.length) useWorkbook.getState().update(sid, (l) => drop.reduce((acc, w) => removeWin(acc, w.id).layout, l));
    })().finally(() => { opening.delete(sid); });
    opening.set(sid, p);
  }
  return p;
}

/** Bring this screen's worksheets in line with one `follow`; `newest` says whether a later one has arrived since. */
async function applyFollow(m: Follow, newest: () => boolean) {
  const r = reconcile(useWorkbook.getState().sheets, m.sheets);
  const tmux = new Map(r.keep.map((k) => [k.sessionId, k.tmux]));
  const wb = useWorkbook.getState();
  if (wb.sheets.some((x) => tmux.has(x.sessionId) && tmux.get(x.sessionId) !== x.tmux)) {
    useWorkbook.setState({ sheets: wb.sheets.map((x) => (tmux.has(x.sessionId) ? { ...x, tmux: tmux.get(x.sessionId) } : x)) });
  }
  for (const p of r.repoint) rebindSheet(p.from, p.to, p.tmux);
  for (const id of r.drop) useWorkbook.getState().closeSheet(id);
  if (m.active === null) {
    if (useWorkbook.getState().active !== null) useWorkbook.setState({ active: null });
    return;
  }
  if (!hasSheet(m.active)) {
    // Opened here only once it is the one showing in main (its layout here comes from this screen's own row).
    const f = m.sheets.find((x) => x.sessionId === m.active);
    if (!f) return;
    await openMainTab(f);
    if (!newest()) return; // main moved on while it opened
  }
  if (useWorkbook.getState().active !== m.active && hasSheet(m.active)) useWorkbook.getState().setActive(m.active);
}

const validFollow = (m: Follow) => typeof m.owner === 'string' && Array.isArray(m.sheets)
  && m.sheets.every((s) => !!s && typeof s.sessionId === 'string' && typeof s.cwd === 'string') && (m.active === null || typeof m.active === 'string');

/** Closing on purpose (Close screen): it stays closed after a restart. */
let closing = false;
let saidBye = false;
function sayBye() {
  if (saidBye || SCREEN === 1) return;
  saidBye = true;
  post({ t: 'screen-bye', screen: SCREEN });
}
/** Remember whether screen n comes back on the next start, and where it is (not while minimised: no real place then). */
function rememberHere(n: Extra, open: boolean) {
  writeSaved(n, document.visibilityState === 'visible' ? { ...positionHere(), open } : { open });
}

/**
 * "Close screen": remembered as closed (it doesn't come back on the next start), goodbye to the others, then the
 * window closes. Its windows stay in its saved row for each project (main's chip offers them).
 */
export function closeThisScreen() {
  if (SCREEN === 1) return;
  if (!participating()) { thisWindow.close(); return; }
  closing = true;
  rememberHere(SCREEN, false);
  // Its last layout saves first (see afterSaves), then goodbye: main's chip then counts the windows left in its row.
  afterSaves(() => { sayBye(); thisWindow.close(); });
}

/**
 * Run screen n: take its lock (or close as a second copy), say hello, follow main, and watch for main going away
 * (closing itself after MS.grace, or MS.reloadGrace when main said it is reloading, unless main says hello again).
 * Also applies templates main sends, remembers where it is, and says goodbye when it closes or reloads. Returns the
 * function that stops it and lets go of its locks.
 */
export function startScreen(n: Extra): () => void {
  // CodeWorks opens its screens without an opener (noopener), so an opener is another page that opened /?screen=N: it
  // keeps no handle on this window (it could send it to a look-alike sign-in page later).
  if (window.opener) window.opener = null;
  let stopped = false;
  let release = () => {};
  const held = new Promise<void>((r) => { release = r; });
  let watch: AbortController | null = null;
  let grace: ReturnType<typeof setTimeout> | undefined;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (ms: number, fn: () => void) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); };
  let untrack = () => {};
  /** Main said it is reloading (F5, its Reload button): until then a missing main gets MS.reloadGrace. */
  let soonUntil = 0;

  const closeForGood = () => {
    if (stopped) return;
    rememberHere(n, true);
    sayBye();
    afterSaves(() => thisWindow.close()); // comes back with main's next start
  };
  const mainGone = () => {
    dropEntry(1);
    useScreens.setState({ mainGone: true });
    clearTimeout(grace);
    grace = setTimeout(closeForGood, Date.now() < soonUntil ? MS.reloadGrace : MS.grace);
  };
  const watchOwner = () => {
    const ac = new AbortController();
    watch = ac;
    void navigator.locks.request(OWNER_LOCK, { signal: ac.signal }, () => {
      if (stopped || ac.signal.aborted) return;
      watch = null; // handed straight back: it is main's
      mainGone();
    }).catch(() => undefined);
  };
  /** Main is (still or again) there: stop the countdown and wait in line for its lock again. */
  const rejoin = (owner: string) => {
    if (useScreens.getState().owner !== owner) useScreens.setState({ owner });
    if (!useScreens.getState().mainGone) return;
    clearTimeout(grace);
    grace = undefined;
    soonUntil = 0;
    useScreens.setState({ mainGone: false });
    if (!watch) watchOwner();
  };

  // Follows are applied one at a time, in order; of those that arrive while one opens a worksheet only the newest runs.
  let latest = 0;
  let applying = false;
  let waiting: Follow | null = null;
  const run = async (m: Follow, seq: number) => {
    applying = true;
    try { await applyFollow(m, () => seq === latest && !stopped); } catch (e) { console.error('[screens] follow', e); }
    applying = false;
    if (stopped) return;
    if (waiting) { const next = waiting; waiting = null; void run(next, latest); return; }
    // Main's session couldn't be opened here (its row didn't load): again a little later, while it is still the newest.
    const want = m.active;
    if (seq === latest && want !== null && m.sheets.some((x) => x.sessionId === want) && !hasSheet(want)) {
      later(RETRY_OPEN_MS, () => { if (seq === latest && !applying && !stopped) void run(m, seq); });
    }
  };
  const takeFollow = (m: Follow) => {
    const seq = ++latest;
    useScreens.setState({ follow: m });
    if (applying) { waiting = m; return; }
    void run(m, seq);
  };

  const applyLayout = (m: Extract<ScreenMsgBody, { t: 'apply-layout' }>) => {
    // A part this build can't read leaves this screen and its row as they are. A window of a kind from a newer build
    // doesn't make it unreadable: it is kept as it is (workbook.ts validWin) and shows as "needs a newer CodeWorks".
    const l = normalizeLayout(m.layout);
    if (!l) return;
    const wb = useWorkbook.getState();
    if (wb.sheets.some((x) => x.sessionId === m.sessionId)) { wb.update(m.sessionId, () => cloneLayout(l)); return; }
    // Not showing here: straight into this screen's row for that project (an interview's is never saved).
    if (m.interview || typeof m.folder !== 'string' || !m.folder) return;
    void api('/api/layouts', { method: 'PUT', body: { folder: m.folder, screen: n, layout: l } }).catch(() => undefined);
  };

  const join = () => {
    useScreens.setState({ joined: true });
    post({ t: 'screen-hello', screen: n });
    watchOwner();
    untrack = trackHere(n, () => !closing);
    later(CORRECT_AFTER_MS, () => correctHere(n));
  };
  const ask = (again: boolean) => void navigator.locks.request(screenLock(n), { ifAvailable: true }, async (lock) => {
    if (stopped) return;
    if (!lock) {
      if (!again) { later(LOCK_RETRY_MS, () => ask(true)); return; }
      useScreens.setState({ duplicate: true });
      later(DUPLICATE_CLOSE_MS, () => thisWindow.close());
      return;
    }
    join();
    await held; // ours until this window closes or stops
  }).catch(() => undefined);
  ask(false);

  const off = onMsg((m) => {
    if (!participating()) return;
    switch (m.t) {
      case 'main-hello':
      case 'roll-call':
        if (typeof m.owner === 'string') rejoin(m.owner);
        break;
      case 'follow':
        if (!validFollow(m)) break;
        rejoin(m.owner);
        takeFollow(m);
        break;
      case 'reload':
        if (m.soon) soonUntil = Date.now() + MS.reloadGrace;
        else afterSaves(() => thisWindow.reload()); // a new version: every window on the same build
        break;
      case 'close-screen':
        if (m.screen === n) closeThisScreen();
        break;
      case 'apply-layout':
        if (m.screen === n) applyLayout(m);
        break;
    }
  });
  // Closed with its X, or reloading: main marks it closed unless it says hello again soon.
  const onHide = () => { if (participating()) sayBye(); };
  window.addEventListener('pagehide', onHide);

  return () => {
    stopped = true;
    release();
    watch?.abort();
    watch = null;
    off();
    untrack();
    window.removeEventListener('pagehide', onHide);
    clearTimeout(grace);
    for (const t of timers) clearTimeout(t);
    timers.clear();
    useScreens.setState({ joined: false });
  };
}
