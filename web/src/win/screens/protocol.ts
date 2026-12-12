import type { Layout, ViewKind, Win } from '../workbook';
import type { WinPicks } from '../browserRequests';
import type { ParsedPrompt } from '../parts/options';

/**
 * Extra screens: more CodeWorks browser windows showing more of one session's windows. Main (screen 1)
 * keeps the worksheet tabs and the active session; Screen 2 and Screen 3 (`/?screen=N`) follow it. The windows talk
 * over the BroadcastChannel CHANNEL in the messages below: `bus.post` adds `v: PROTOCOL`, and receivers drop any other
 * `v`, so a window still on an older build ignores them. Type-only imports: nothing here loads the workbook at run time.
 */
export type ScreenNo = 1 | 2 | 3; export type Extra = 2 | 3;
export const EXTRA: readonly Extra[] = [2, 3];
export const PROTOCOL = 1; export const CHANNEL = 'codeworks-screens'; export const OWNER_LOCK = 'cw-owner';
/** Held by Screen N for its whole life: a second copy of it can't get it and closes itself. */
export const screenLock = (n: Extra) => `cw-screen-${n}`;
/** Waits and timeouts, in milliseconds. */
export const MS = { grace: 10_000, reloadGrace: 60_000, hello: 4_000, rollCall: 1_000, moveAck: 3_000, routeAck: 1_500,
  liveness: 5_000, closedOnPurpose: 5_000, position: 2_000, unmountSettle: 50 } as const;
/** `?screen=2` or `?screen=3`; anything else is main. */
export function parseScreen(search: string): ScreenNo { const v = new URLSearchParams(search).get('screen'); return v === '2' ? 2 : v === '3' ? 3 : 1; }
/** Which window this is, read once when the page loads. */
export const SCREEN: ScreenNo = typeof location === 'undefined' ? 1 : parseScreen(location.search);
export const screenName = (n: ScreenNo) => (n === 1 ? 'Main' : `Screen ${n}`);
/** A move's or route's `until` as a time to keep to; Infinity when it has none (an older build sends none) or junk. */
export const untilOf = (until: unknown): number => (typeof until === 'number' && Number.isFinite(until) ? until : Infinity);
/** One of main's worksheet tabs, as screens follow it. */
export interface FollowSheet { sessionId: string; tmux?: string; cwd: string; interview: boolean; conversation: boolean }
/** The pending "open this" request a focus route carries (a file, a design board, a page for the Browser window). */
export interface FocusPayload { diagram?: { project: string; path: string }; file?: { cwd: string; path: string; line?: number }; board?: { project: string; name: string; capture?: unknown }; browser?: { sessionId: string; url: string; pick: boolean; markup?: boolean } }
/** A floating window's place (fractions of the grid); a maximized one says so, a snapped one sends its own size too. */
export type FloatRect = { x: number; y: number; w: number; h: number; max?: true; snapped?: { w: number; h: number } };
export type ScreenMsgBody =
  | { t: 'main-hello'; owner: string }
  | { t: 'follow'; owner: string; sheets: FollowSheet[]; active: string | null; present?: boolean }
  | { t: 'roll-call'; owner: string }
  | { t: 'reload'; owner: string; soon: boolean }            // soon: main itself reloads (wait longer); else screens reload too
  | { t: 'close-screen'; owner: string; screen: Extra }
  | { t: 'apply-layout'; owner: string; screen: Extra; sessionId: string; folder: string; interview: boolean; layout: Layout }
  | { t: 'screen-hello'; screen: Extra }
  | { t: 'screen-bye'; screen: Extra }
  | { t: 'screen-state'; screen: ScreenNo; sessionId: string | null; layout: Layout | null; fallback?: boolean } // fallback: main's, until its project's row is read
  | { t: 'open-sheet'; sheet: { sessionId: string; tmux?: string; cwd: string; interview?: boolean } }
  | { t: 'open-tmux'; tmux: string }
  // until (move, route): the time (Date.now(); every window has the PC's clock) after which the sender takes no yes; the target refuses it then
  | { t: 'move'; id: string; from: ScreenNo; to: ScreenNo; sessionId: string; win: Win; rect: FloatRect | null; picks: WinPicks | null; until?: number }
  | { t: 'move-ack'; id: string; ok: boolean; reason?: string }
  | { t: 'route'; id: string; from: ScreenNo; to: ScreenNo; sessionId: string; view: ViewKind; kind: 'focus' | 'insert'; text?: string; focus?: FocusPayload; until?: number }
  | { t: 'route-ack'; id: string; ok: boolean }
  | { t: 'prompt-shown'; screen: ScreenNo; tmux: string; prompt: ParsedPrompt | null }
  | { t: 'android'; screen: ScreenNo; sessionId: string; pkg?: string; serial?: string; showBump?: boolean };
export type ScreenMsg = ScreenMsgBody & { v: number };
