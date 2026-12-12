import { go } from '../nav';
import { frontQuietly, useWorkbook, VIEWS, type Win } from '../workbook';
import { addFloatingAt, removeWin, winsOf } from '../docking';
import { useBrowserPicks, type WinPicks } from '../browserRequests';
import { newId, onMsg, post, waitFor } from './bus';
import { isScreenNo, participating, screenOpen, useScreens } from './registry';
import { openMainTab } from './follow';
import { MS, SCREEN, screenName, untilOf, type Extra, type FloatRect, type FollowSheet, type ScreenMsg, type ScreenMsgBody, type ScreenNo } from './protocol';

/**
 * Window › Move to: a window leaves this screen's worksheet and lands, floating, on the same
 * session's worksheet in another screen. The same window travels (its id, kind and text size), so a Browser window keeps
 * its page (the server's tab is keyed by session and window id) and nothing is ever duplicated. The target answers with
 * `move-ack`; without a yes in time the window comes back here.
 */

export type MoveResult = { ok: true } | { ok: false; reason: string };
type Move = Extract<ScreenMsgBody, { t: 'move' }>;
type MoveAck = Extract<ScreenMsg, { t: 'move-ack' }>;

/** A window id other windows can use: a Browser window's server tab key needs this shape (server ws.ts). */
const WIN_ID = /^[\w-]{1,64}$/;
/**
 * The target finishes a move this long before the sender stops waiting (MS.moveAck), or refuses it: a yes that arrives
 * after the sender put the window back would leave it on both screens. Counted from when the sender sent it (`until`),
 * so a move the target only gets to late (a dialog held its page) is refused too.
 */
const ACK_MARGIN_MS = 500;

const no = (reason: string): MoveResult => ({ ok: false, reason });
/** A window's name in a reason (after "Couldn't move the window:"). */
const nameOf = (n: ScreenNo) => (n === 1 ? 'the main window' : screenName(n));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const picksKey = (sessionId: string, winId: string) => `${sessionId}:${winId}`;

/**
 * Move a window of a session's worksheet here to the same session on screen `to` (it must be open: the menu opens it
 * first). The window leaves at once; its unmount clean-up runs (the Style guide stash, Notepad and board saves) before
 * it travels. Without a yes from the target it is put back here, floating where it was (or where new windows go), in
 * front. The reason reads after "Couldn't move the window:".
 */
export async function moveToScreen(sessionId: string, winId: string, to: ScreenNo): Promise<MoveResult> {
  if (!participating()) return no("this window isn't connected to the other screens.");
  if (!isScreenNo(to) || to === SCREEN) return no('it is already here.');
  if (!screenOpen(to)) return no(`${nameOf(to)} is not open.`);
  const sheet = useWorkbook.getState().sheets.find((x) => x.sessionId === sessionId);
  const out = sheet ? removeWin(sheet.layout, winId) : null;
  const win = out?.win;
  if (!win) return no('that window is no longer here.');
  // A plain float keeps its place there; a maximized or snapped one stays so (Windows 11 windows). Minimized never travels.
  const f = out.float;
  const rect: FloatRect | null = f ? { x: f.x, y: f.y, w: f.w, h: f.h, ...(f.max === true ? { max: true as const } : {}), ...(f.snapped ? { snapped: { w: f.snapped.w, h: f.snapped.h } } : {}) } : null;
  useWorkbook.getState().update(sessionId, (l) => removeWin(l, winId).layout);
  await sleep(MS.unmountSettle);
  // A Browser window's picks (the owner's notes, the reload waiting for Claude, a message that couldn't be placed) go with
  // it; read now, after its clean-up.
  const key = picksKey(sessionId, win.id);
  const picks = win.view === 'browser' ? useBrowserPicks.getState().wins[key] ?? null : null;
  const id = newId();
  const ack = waitFor<MoveAck>((m) => m.t === 'move-ack' && m.id === id, MS.moveAck);
  post({ t: 'move', id, from: SCREEN, to, sessionId, win, rect, picks, until: Date.now() + MS.moveAck - ACK_MARGIN_MS });
  const r = await ack;
  if (r?.ok === true) {
    if (picks) useBrowserPicks.setState((s) => { const wins = { ...s.wins }; delete wins[key]; return { wins }; });
    return { ok: true };
  }
  // Back here, floating, in front (unless it has come back already).
  const wb = useWorkbook.getState();
  wb.update(sessionId, (l) => (winsOf(l).some((w) => w.id === win.id) ? l : addFloatingAt(l, win, rect)));
  frontQuietly(sessionId, win.id); // coming back is not use
  if (!r) return no(`${nameOf(to)} didn't answer.`);
  return no(typeof r.reason === 'string' && r.reason ? r.reason : `${nameOf(to)} couldn't take it.`);
}

/** Wait until screen n is open (it said hello). False when it isn't within `ms`. */
export function waitForScreen(n: Extra, ms: number): Promise<boolean> {
  if (screenOpen(n)) return Promise.resolve(true);
  return new Promise((resolve) => {
    let off = () => {};
    const timer = setTimeout(() => { off(); resolve(false); }, ms);
    off = useScreens.subscribe(() => {
      if (!screenOpen(n)) return;
      clearTimeout(timer);
      off();
      resolve(true);
    });
  });
}

/** A window as another window sent it: a usable id and a known kind (else null). Sizes it can do without. */
function readWin(x: unknown): Win | null {
  const w = x as Partial<Win> | null;
  if (!w || typeof w !== 'object' || typeof w.id !== 'string' || !WIN_ID.test(w.id) || typeof w.view !== 'string' || !Object.hasOwn(VIEWS, w.view)) return null;
  const pos = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d);
  return { id: w.id, view: w.view, size: pos(w.size, 50), scale: pos(w.scale, 1) };
}

/**
 * A floating window's place as another window sent it: x, y, w and h numbers (else null: it lands where new windows go),
 * `max` only when exactly true, `snapped` only with w and h in (0, 1]. An older sender's rect has neither.
 */
export function readRect(x: unknown): FloatRect | null {
  const r = x as Partial<FloatRect> | null;
  if (!r || typeof r !== 'object' || ![r.x, r.y, r.w, r.h].every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  const frac = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1;
  const s = r.snapped as { w?: unknown; h?: unknown } | undefined;
  return { x: r.x!, y: r.y!, w: r.w!, h: r.h!, ...(r.max === true ? { max: true as const } : {}), ...(s && typeof s === 'object' && frac(s.w) && frac(s.h) ? { snapped: { w: s.w as number, h: s.h as number } } : {}) };
}

/** A Browser window's picks as another window sent them, or null. */
function readPicks(x: unknown): WinPicks | null {
  const p = x as Partial<WinPicks> | null;
  if (!p || typeof p !== 'object' || !p.notes || typeof p.notes !== 'object' || Array.isArray(p.notes)) return null;
  return {
    notes: Object.fromEntries(Object.entries(p.notes).filter(([, v]) => typeof v === 'string')),
    wait: p.wait && typeof p.wait === 'object' ? p.wait : null,
    unsent: p.unsent && typeof p.unsent === 'object' ? p.unsent : null,
  };
}

const hasSheet = (sessionId: string) => useWorkbook.getState().sheets.some((x) => x.sessionId === sessionId);

/** A screen catching up: main's tab for this session, as soon as main has said it has one (null at `deadline`). */
function followSheet(sessionId: string, deadline: number): Promise<FollowSheet | null> {
  const find = () => useScreens.getState().follow?.sheets.find((x) => x.sessionId === sessionId) ?? null;
  const now = find();
  if (now || Date.now() >= deadline) return Promise.resolve(now);
  return new Promise((resolve) => {
    let off = () => {};
    const timer = setTimeout(() => { off(); resolve(find()); }, deadline - Date.now());
    off = useScreens.subscribe(() => {
      const f = find();
      if (!f) return;
      clearTimeout(timer);
      off();
      resolve(f);
    });
  });
}

/**
 * Take a window another screen sends here: it lands floating on this screen's worksheet for that session, at the place
 * it had (or where new windows go), in front. A screen without that worksheet yet opens it from main's tabs first
 * (openMainTab), and shows it if main does. A second delivery of the same move finds the window here and changes
 * nothing. Refused once the sender has stopped waiting for the answer (`until`, else this window's own count).
 */
async function receive(m: Move): Promise<MoveResult> {
  const deadline = Math.min(Date.now() + MS.moveAck - ACK_MARGIN_MS, untilOf(m.until));
  const late = () => Date.now() > deadline;
  const win = readWin(m.win);
  if (!win || typeof m.sessionId !== 'string') return no("the window couldn't be read.");
  const sid = m.sessionId;
  if (!hasSheet(sid) && SCREEN > 1 && !late()) {
    const f = await followSheet(sid, deadline);
    if (f && !late()) {
      await openMainTab(f);
      if (hasSheet(sid) && useScreens.getState().follow?.active === sid && useWorkbook.getState().active !== sid) useWorkbook.getState().setActive(sid);
    }
  }
  if (!hasSheet(sid)) return no(`${nameOf(SCREEN)} doesn't show this session.`);
  if (late()) return no(`${nameOf(SCREEN)} took too long.`);
  const wb = useWorkbook.getState();
  const sheet = wb.sheets.find((x) => x.sessionId === sid);
  if (sheet && !winsOf(sheet.layout).some((w) => w.id === win.id)) {
    const picks = win.view === 'browser' ? readPicks(m.picks) : null;
    if (picks) useBrowserPicks.getState().patch(picksKey(sid, win.id), picks);
    const rect = readRect(m.rect);
    wb.update(sid, (l) => (winsOf(l).some((w) => w.id === win.id) ? l : addFloatingAt(l, win, rect)));
  }
  frontQuietly(sid, win.id); // a window moved onto this screen is not "brought to the front" in the use count
  if (SCREEN === 1) go({ page: 'sessions' });
  return { ok: true };
}

/** This window's side: take the windows the other screens send it, and answer each one. Returns the function that stops it. */
export function startMoves(): () => void {
  return onMsg((m) => {
    if (m.t !== 'move' || m.to !== SCREEN || typeof m.id !== 'string' || !participating()) return;
    void receive(m)
      .catch((e): MoveResult => { console.error('[screens] move', e); return no(`${nameOf(SCREEN)} couldn't take it.`); })
      .then((r) => post({ t: 'move-ack', id: m.id, ...r }));
  });
}
