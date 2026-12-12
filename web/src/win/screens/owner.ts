import { useApp } from '../../store/app';
import { go } from '../nav';
import { activeSheet, afterSaves, useWorkbook } from '../workbook';
import { hasView } from '../docking';
import { newId, onMsg, post, thisWindow } from './bus';
import { isExtra, participating, screenOpen, useScreens } from './registry';
import { openScreen, readSaved, writeSaved } from './placement';
import { isPresenting, onPresentChange, ownBeforePresenting } from '../../features/projector/store';
import { EXTRA, MS, OWNER_LOCK, SCREEN, type Extra, type FollowSheet } from './protocol';

/**
 * Main's side of the extra screens: the main window holding `cw-owner` leads them. It tells
 * them which worksheet tabs it has and which one is showing, answers their hellos, opens the sessions they ask for, and
 * reopens the screens that were open when CodeWorks last closed. Another main window of this browser (a second app
 * window, a tab) waits in line for the lock and takes no part until the owner closes.
 */

const ID_KEY = 'cw-main-id';
let id: string | null = null;

/** This main window's id as the screens know it. Kept in this tab's storage, so a reload is the same owner coming back. */
export function ownerId(): string {
  if (id) return id;
  try { id = sessionStorage.getItem(ID_KEY); } catch { /* blocked */ }
  if (!id) {
    id = newId();
    try { sessionStorage.setItem(ID_KEY, id); } catch { /* blocked */ }
  }
  return id;
}

/** Main's worksheet tabs as the screens follow them, and the one showing (as the Workbook page picks it). */
export function followOf(): { sheets: FollowSheet[]; active: string | null; present?: true } {
  return {
    sheets: useWorkbook.getState().sheets.map((sh) => ({ sessionId: sh.sessionId, tmux: sh.tmux, cwd: sh.cwd, interview: ownBeforePresenting(sh.sessionId) ?? !!sh.ownLayout, conversation: hasView(sh.layout, 'conversation') })),
    active: activeSheet()?.sessionId ?? null,
    // Projector layout: the extra screens go blank while main presents.
    ...(isPresenting() ? { present: true } : {}),
  };
}

/** The roll-call and the reopening happen once per page load (React StrictMode starts the owner twice). */
let reopenDone = false;

/**
 * Become the owner when `cw-owner` is ours (at once, unless another main window has it), then lead the screens until
 * stopped: say hello, send `follow` on every change of tabs, answer hellos, mark a screen closed on purpose when it
 * says goodbye and doesn't come back within MS.closedOnPurpose, open what screens ask for, and tell them when main is
 * reloading. Returns the function that stops it and lets go of the lock.
 */
export function startOwner(): () => void {
  const me = ownerId();
  let stopped = false;
  const ac = new AbortController();
  let release = () => {};
  const held = new Promise<void>((r) => { release = r; });
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (ms: number, fn: () => void) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); };
  const byeTimers = new Map<Extra, ReturnType<typeof setTimeout>>();
  const keepOpen = (n: Extra) => { clearTimeout(byeTimers.get(n)); byeTimers.delete(n); };

  let lastFollow = '';
  const sendFollow = (force: boolean) => {
    if (!participating()) return;
    const f = followOf();
    const sig = JSON.stringify(f);
    if (!force && sig === lastFollow) return;
    lastFollow = sig;
    post({ t: 'follow', owner: me, ...f });
  };

  /**
   * After the roll-call: open the screens that were open last time and didn't answer (pop-ups allowed, or a chip). Not
   * one that just said goodbye: it is reloading (and comes back by itself) or was closed on purpose.
   */
  const reopen = () => {
    reopenDone = true;
    if (!participating()) return;
    const saved = readSaved();
    for (const n of EXTRA) if (saved[n]?.open && !screenOpen(n) && !useScreens.getState().opening[n] && !byeTimers.has(n)) openScreen(n);
  };

  void navigator.locks.request(OWNER_LOCK, { signal: ac.signal }, async () => {
    if (stopped) return;
    useScreens.setState({ joined: true, isOwner: true, owner: me });
    post({ t: 'main-hello', owner: me });
    sendFollow(true);
    if (!reopenDone) {
      post({ t: 'roll-call', owner: me });
      later(MS.rollCall, reopen);
    }
    await held; // ours until this window closes or stops
  }).catch(() => undefined); // stopped while waiting in line

  const offWb = useWorkbook.subscribe(() => sendFollow(false));
  const offPresent = onPresentChange(() => sendFollow(false));
  const off = onMsg((m) => {
    if (!participating()) return;
    switch (m.t) {
      case 'screen-hello':
        if (!isExtra(m.screen)) break;
        keepOpen(m.screen); // back within the wait: it was reloading
        sendFollow(true);
        break;
      case 'screen-bye': {
        const n = m.screen;
        if (!isExtra(n)) break;
        // Closed on purpose, unless it says hello again soon (a reload). A browser shutting down takes main with it
        // within this wait, so the screen stays open for the next start.
        keepOpen(n);
        byeTimers.set(n, setTimeout(() => { byeTimers.delete(n); writeSaved(n, { open: false }); }, MS.closedOnPurpose));
        break;
      }
      case 'open-sheet': {
        const s = m.sheet;
        if (!s || typeof s.sessionId !== 'string' || typeof s.cwd !== 'string') break;
        void useWorkbook.getState().open({
          sessionId: s.sessionId, cwd: s.cwd, ...(typeof s.tmux === 'string' ? { tmux: s.tmux } : {}), ...(typeof s.interview === 'boolean' ? { interview: s.interview } : {}),
        }).then(() => go({ page: 'sessions' }));
        break;
      }
      case 'open-tmux': {
        const sess = typeof m.tmux === 'string' && m.tmux ? useApp.getState().sessions.find((x) => x.tmux === m.tmux) : undefined;
        if (sess) void useWorkbook.getState().open({ sessionId: sess.id, tmux: m.tmux, cwd: sess.cwd }).then(() => go({ page: 'sessions' }));
        break;
      }
    }
  });

  // F5, Ctrl+R, Ctrl+Shift+R, Ctrl+F5: main is coming back, so the screens wait longer. The reload itself goes ahead.
  const onKey = (e: KeyboardEvent) => {
    if (!participating() || e.altKey) return;
    if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && (e.key === 'r' || e.key === 'R'))) post({ t: 'reload', owner: me, soon: true });
  };
  window.addEventListener('keydown', onKey, true);

  return () => {
    stopped = true;
    ac.abort();
    release();
    off();
    offWb();
    offPresent();
    window.removeEventListener('keydown', onKey, true);
    for (const t of timers) clearTimeout(t);
    timers.clear();
    for (const t of byeTimers.values()) clearTimeout(t);
    byeTimers.clear();
    useScreens.setState({ joined: false, isOwner: false });
  };
}

/**
 * Reload this window. The owner first tells the screens: after a new version they reload too (every window on the same
 * build); otherwise main is coming back and they wait for it.
 */
export function reloadAll(newVersion: boolean) {
  if (SCREEN === 1 && participating()) post({ t: 'reload', owner: ownerId(), soon: !newVersion });
  afterSaves(() => thisWindow.reload()); // its last layout saves first (see afterSaves)
}
