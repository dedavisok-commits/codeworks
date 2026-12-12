import { participating, screenOpen, useScreens } from './registry';
import { EXTRA, MS, SCREEN, type Extra } from './protocol';

/**
 * Where each screen goes: opening one, remembering where it is on this PC, and putting it
 * back on its monitor after a restart. Monitors come from the Window Management API once the owner allowed it (asked once,
 * from a screen's "Remember this monitor"); without it, screens open near main and are remembered by coordinates.
 */

/** A monitor as the Window Management API describes it (the parts kept). */
export interface Monitor { label: string; left: number; top: number; width: number; height: number; availLeft: number; availTop: number; availWidth: number; availHeight: number }
/** Where a screen was on this PC (`left`/`top` are its outer corner, as screenX/screenY), and whether it was open. */
export interface SavedScreen {
  open: boolean; left: number; top: number; innerW: number; innerH: number; outerW: number; outerH: number; monitor: Monitor | null;
  /** Where it was asked to open: the screen moves itself there if the browser put it elsewhere. */
  want?: { left: number; top: number; innerW: number; innerH: number } | null;
  at: number;
}
export type SavedScreens = Partial<Record<Extra, SavedScreen>>;
/** The window opening a screen: its own place and the available area of the monitor it is on. */
export interface Here { screenX: number; screenY: number; outerWidth: number; outerHeight: number; innerWidth: number; innerHeight: number; availWidth: number; availHeight: number }
/** Where to open a screen (inner size, outer corner), and which rule chose it. */
export interface Placement { left: number; top: number; width: number; height: number; how: 'monitor' | 'saved' | 'free-monitor' | 'near-main' }

const KEY = 'cw-screens';
const ASKED = 'cw-screens-asked';
const MIN_W = 320, MIN_H = 240;

/* ---------------- remembered places (localStorage, per PC and origin) ---------------- */

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function readMonitor(x: unknown): Monitor | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  const [left, top, width, height, availLeft, availTop, availWidth, availHeight] = ['left', 'top', 'width', 'height', 'availLeft', 'availTop', 'availWidth', 'availHeight'].map((k) => num(o[k]));
  if (typeof o.label !== 'string' || left === null || top === null || width === null || height === null || availLeft === null || availTop === null
    || availWidth === null || availHeight === null || availWidth <= 0 || availHeight <= 0) return null;
  return { label: o.label.slice(0, 200), left, top, width, height, availLeft, availTop, availWidth, availHeight };
}

function readOne(x: unknown): SavedScreen | null {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const o = x as Record<string, unknown>;
  const w = o.want && typeof o.want === 'object' ? o.want as Record<string, unknown> : null;
  const want = w && ['left', 'top', 'innerW', 'innerH'].every((k) => num(w[k]) !== null)
    ? { left: w.left as number, top: w.top as number, innerW: w.innerW as number, innerH: w.innerH as number } : null;
  return {
    open: o.open === true, left: num(o.left) ?? 0, top: num(o.top) ?? 0, innerW: num(o.innerW) ?? 0, innerH: num(o.innerH) ?? 0,
    outerW: num(o.outerW) ?? 0, outerH: num(o.outerH) ?? 0, monitor: readMonitor(o.monitor), want, at: num(o.at) ?? 0,
  };
}

/** What this PC remembers about each screen. Anything unreadable counts as nothing remembered. */
export function readSaved(): SavedScreens {
  let raw: unknown;
  try { raw = JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { return {}; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: SavedScreens = {};
  for (const n of EXTRA) { const s = readOne((raw as Record<string, unknown>)[n]); if (s) out[n] = s; }
  return out;
}

/** Change what this PC remembers about screen n (the rest of it stays). */
export function writeSaved(n: Extra, patch: Partial<SavedScreen>) {
  const all = readSaved();
  const cur = all[n] ?? { open: false, left: 0, top: 0, innerW: 0, innerH: 0, outerW: 0, outerH: 0, monitor: null, want: null, at: 0 };
  all[n] = { ...cur, ...patch, at: Date.now() };
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* storage full or blocked */ }
}

/* ---------------- choosing the place ---------------- */

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(Math.max(lo, hi), v));
const hasPlace = (s: SavedScreen | null | undefined): s is SavedScreen => !!s && s.innerW >= 100 && s.innerH >= 100;
/** The browser's frame around the page (title bar, address strip), as last seen; 0 when unknown. */
const frameOf = (s: { outerW: number; innerW: number; outerH: number; innerH: number } | null | undefined) =>
  s && s.outerW > 0 && s.outerH > 0 ? { w: clamp(s.outerW - s.innerW, 0, 200), h: clamp(s.outerH - s.innerH, 0, 300) } : { w: 0, h: 0 };
const inside = (m: Monitor, x: number, y: number) => x >= m.left && x < m.left + m.width && y >= m.top && y < m.top + m.height;
const round = (p: Placement): Placement => ({ ...p, left: Math.round(p.left), top: Math.round(p.top), width: Math.round(p.width), height: Math.round(p.height) });

/**
 * Where screen n opens, by the first rule that fits:
 * 1. its saved monitor is plugged in (found by label, the same size preferred): the same place on it, kept inside it;
 * 2. saved coordinates (no monitors known, or they are on one): as saved; without the permission the browser may
 *    move it onto main's monitor;
 * 3. monitors known and it never opened here: filling the first monitor that has neither main nor an open screen;
 * 4. otherwise near main, each screen a little further down and right.
 * A monitor that was unplugged since lands on rule 4: main's monitor.
 */
export function placeFor(n: Extra, saved: SavedScreen | null | undefined, monitors: Monitor[] | null, here: Here, takenLabels: Iterable<string> = []): Placement {
  const mons = monitors?.length ? monitors : null;
  const was = hasPlace(saved) ? saved.monitor : null;
  if (hasPlace(saved) && was?.label && mons) {
    const score = (m: Monitor) => (m.width === was.width && m.height === was.height ? 2 : 0) + (m.left === was.left && m.top === was.top ? 1 : 0);
    const m = mons.filter((x) => x.label === was.label).sort((a, b) => score(b) - score(a))[0];
    if (m) {
      const f = frameOf(saved);
      const width = Math.max(MIN_W, Math.min(saved.innerW, m.availWidth - f.w));
      const height = Math.max(MIN_H, Math.min(saved.innerH, m.availHeight - f.h));
      return round({
        left: clamp(m.availLeft + saved.left - was.availLeft, m.availLeft, m.availLeft + m.availWidth - width - f.w),
        top: clamp(m.availTop + saved.top - was.availTop, m.availTop, m.availTop + m.availHeight - height - f.h),
        width, height, how: 'monitor',
      });
    }
    // Its monitor is unplugged: rule 4, main's monitor.
  } else if (hasPlace(saved) && (!mons || mons.some((m) => inside(m, saved.left + saved.outerW / 2, saved.top + Math.min(40, saved.outerH / 2))))) {
    return round({ left: saved.left, top: saved.top, width: saved.innerW, height: saved.innerH, how: 'saved' });
  }
  if (mons && !hasPlace(saved)) {
    const taken = new Set([...takenLabels].filter(Boolean));
    const free = mons.find((m) => m.label && !taken.has(m.label));
    if (free) {
      const f = frameOf({ outerW: here.outerWidth, innerW: here.innerWidth, outerH: here.outerHeight, innerH: here.innerHeight });
      return round({ left: free.availLeft, top: free.availTop, width: Math.max(MIN_W, free.availWidth - f.w), height: Math.max(MIN_H, free.availHeight - f.h), how: 'free-monitor' });
    }
  }
  const k = n - 1;
  return round({
    left: here.screenX + 60 * k, top: here.screenY + 60 * k,
    width: Math.max(MIN_W, Math.min(1600, here.availWidth - 120)), height: Math.max(MIN_H, Math.min(1000, here.availHeight - 120)), how: 'near-main',
  });
}

/* ---------------- monitors (Window Management API; types kept local) ---------------- */

interface ScreenDetailed { label?: string; left: number; top: number; width: number; height: number; availLeft: number; availTop: number; availWidth: number; availHeight: number }
interface ScreenDetails extends EventTarget { readonly screens: readonly ScreenDetailed[]; readonly currentScreen: ScreenDetailed }
const wm = () => window as unknown as { getScreenDetails?: () => Promise<ScreenDetails> };

let details: ScreenDetails | null = null;
const monitorWatchers = new Set<() => void>();
const toMonitor = (s: ScreenDetailed): Monitor => ({
  label: String(s.label ?? '').slice(0, 200), left: s.left, top: s.top, width: s.width, height: s.height, availLeft: s.availLeft, availTop: s.availTop, availWidth: s.availWidth, availHeight: s.availHeight,
});
function useDetails(d: ScreenDetails) {
  if (details === d) return;
  details = d;
  d.addEventListener?.('currentscreenchange', () => monitorWatchers.forEach((f) => f()));
  monitorWatchers.forEach((f) => f());
}
const monitorsNow = (): Monitor[] | null => (details ? details.screens.map(toMonitor) : null);
const monitorHere = (): Monitor | null => (details?.currentScreen ? toMonitor(details.currentScreen) : null);

const permissionStatus = async (): Promise<PermissionStatus | null> => {
  try { return await navigator.permissions.query({ name: 'window-management' } as unknown as PermissionDescriptor); } catch { return null; }
};

/** Is the browser allowed to see the monitors and place windows on them? */
export async function wmPermission(): Promise<'granted' | 'denied' | 'prompt' | 'unsupported'> {
  if (typeof wm().getScreenDetails !== 'function') return 'unsupported';
  return (await permissionStatus())?.state ?? 'prompt';
}

let watchingPermission = false;
/**
 * Learn the monitors, only when already allowed (never asks), for openScreen to use without waiting. Not allowed yet:
 * they are learnt the moment they are (Remember this monitor, clicked in a screen, allows it for every window).
 */
export async function loadMonitors(): Promise<void> {
  if (typeof wm().getScreenDetails !== 'function') return;
  const status = await permissionStatus();
  if (status?.state === 'granted') {
    try { useDetails(await wm().getScreenDetails!()); } catch { /* not now */ }
    return;
  }
  if (status && !watchingPermission) {
    watchingPermission = true;
    status.addEventListener?.('change', () => { if (status.state === 'granted') void loadMonitors(); });
  }
}

/** Has "Remember this monitor" been used on this PC? */
export function wasAsked(): boolean {
  try { return localStorage.getItem(ASKED) === '1'; } catch { return false; }
}

/**
 * "Remember this monitor" (a click, so the browser may ask): asks once for the monitors and, in a screen, saves the
 * monitor it is on. True when allowed.
 */
export async function askWindowPlacement(): Promise<boolean> {
  try { localStorage.setItem(ASKED, '1'); } catch { /* blocked */ }
  const get = wm().getScreenDetails;
  if (typeof get !== 'function') return false;
  try { useDetails(await get.call(window)); } catch { return false; }
  if (SCREEN !== 1 && participating()) writeSaved(SCREEN, { ...positionHere(), open: true });
  return true;
}

/** More than one monitor (the browser says so without any permission). */
export function isExtended(): boolean {
  return (screen as unknown as { isExtended?: boolean }).isExtended === true;
}

/* ---------------- opening a screen ---------------- */

const hereNow = (): Here => ({
  screenX: window.screenX, screenY: window.screenY, outerWidth: window.outerWidth, outerHeight: window.outerHeight,
  innerWidth: window.innerWidth, innerHeight: window.innerHeight, availWidth: screen.availWidth, availHeight: screen.availHeight,
});

/** The lowest extra screen that is neither open nor opening. */
export function freeScreen(): Extra | null {
  const { opening } = useScreens.getState();
  return EXTRA.find((n) => !screenOpen(n) && !opening[n]) ?? null;
}

const openTimers = new Map<Extra, ReturnType<typeof setTimeout>>();

/**
 * Open screen n (default: the lowest free one) as its own browser window, at its remembered place. Synchronous, so it
 * keeps a click's permission to open a window. The browser returns nothing for a `noopener` window, so the screen's
 * hello within MS.hello says it opened; without one it counts as blocked (pop-ups not allowed), and its chip offers a
 * click. Returns the screen, or null when there is none to open (or this window doesn't take part).
 */
export function openScreen(n?: Extra): Extra | null {
  if (!participating()) return null;
  const k = n ?? freeScreen();
  if (!k) return null;
  if (screenOpen(k) || useScreens.getState().opening[k]) return k;
  const saved = readSaved();
  // Only main can tell which monitors are free (a screen doesn't know main's): opened from a screen (Move to), every
  // monitor counts as taken, so a screen with no place of its own yet opens near this one instead of over main.
  const taken = SCREEN === 1
    ? [monitorHere()?.label ?? '', ...EXTRA.filter((x) => x !== k && screenOpen(x)).map((x) => saved[x]?.monitor?.label ?? '')]
    : (monitorsNow() ?? []).map((m) => m.label);
  const p = placeFor(k, saved[k], monitorsNow(), hereNow(), taken);
  writeSaved(k, { want: { left: p.left, top: p.top, innerW: p.width, innerH: p.height } });
  useScreens.setState((s) => ({ opening: { ...s.opening, [k]: true }, blocked: s.blocked.filter((b) => b !== k) }));
  try { window.open(`/?screen=${k}`, '_blank', `noopener,popup,left=${p.left},top=${p.top},width=${p.width},height=${p.height}`); } catch { /* counted as blocked below */ }
  clearTimeout(openTimers.get(k));
  openTimers.set(k, setTimeout(() => {
    openTimers.delete(k);
    if (!useScreens.getState().opening[k]) return; // it said hello
    useScreens.setState((s) => {
      const opening = { ...s.opening };
      delete opening[k];
      return { opening, blocked: screenOpen(k) || s.blocked.includes(k) ? s.blocked : [...s.blocked, k] };
    });
  }, MS.hello));
  return k;
}

/** Forget the screens still being waited for (startScreens' stop). */
export function stopOpening() {
  for (const t of openTimers.values()) clearTimeout(t);
  openTimers.clear();
  useScreens.setState({ opening: {} });
}

/* ---------------- in a screen: where it is ---------------- */

/** This window's place now (the monitor only when known; otherwise the remembered one stays). */
export function positionHere(): Omit<SavedScreen, 'open' | 'at' | 'want' | 'monitor'> & { monitor?: Monitor } {
  const m = monitorHere();
  return {
    left: window.screenX, top: window.screenY, innerW: window.innerWidth, innerH: window.innerHeight, outerW: window.outerWidth, outerH: window.outerHeight,
    ...(m ? { monitor: m } : {}),
  };
}

/**
 * In screen n: remember where it is, now, every MS.position while it is showing (a moved window fires no event), on
 * resize, on a change of monitor and when the page goes away. `isOpen` says what to remember for the next start.
 * Returns the function that stops it.
 */
export function trackHere(n: Extra, isOpen: () => boolean = () => true): () => void {
  let last = '';
  const save = () => {
    if (document.visibilityState !== 'visible') return; // minimised: its coordinates mean nothing
    const p = { ...positionHere(), open: isOpen() };
    const sig = JSON.stringify(p);
    if (sig === last) return;
    last = sig;
    writeSaved(n, p);
  };
  save();
  const timer = setInterval(save, MS.position);
  window.addEventListener('resize', save);
  window.addEventListener('pagehide', save);
  monitorWatchers.add(save);
  return () => {
    clearInterval(timer);
    window.removeEventListener('resize', save);
    window.removeEventListener('pagehide', save);
    monitorWatchers.delete(save);
  };
}

/**
 * In screen n, once after it opened: if the browser put it more than 40 px from where it was asked to go (some ignore
 * `left`/`top`), move and size it there. Either way the request is used up.
 */
export function correctHere(n: Extra) {
  const w = readSaved()[n]?.want;
  if (!w) return;
  const far = Math.abs(window.screenX - w.left) > 40 || Math.abs(window.screenY - w.top) > 40
    || Math.abs(window.innerWidth - w.innerW) > 40 || Math.abs(window.innerHeight - w.innerH) > 40;
  if (far) {
    try {
      window.moveTo(w.left, w.top);
      window.resizeTo(w.innerW + Math.max(0, window.outerWidth - window.innerWidth), w.innerH + Math.max(0, window.outerHeight - window.innerHeight));
    } catch { /* not allowed here */ }
  }
  writeSaved(n, { want: null });
}
