import { create } from 'zustand';
import type { CwEvent } from '../lib/types';

/**
 * "Open this page in the Browser window" requests (the Preview window's Pick and Mark up buttons): the worksheet's
 * Browser window picks them up once, opens the page and, with `pick`, turns Pick on; with `markup`, opens Mark up on it. With two Browser windows on a worksheet both see
 * the request in the same render, so each one `take`s it and only the first gets it.
 */
export interface BrowserRequest { sessionId: string; url: string; pick: boolean; markup?: boolean; seq: number }
export const useBrowserRequest = create<{ req: BrowserRequest | null; handled: number; open(r: Omit<BrowserRequest, 'seq'>): void; take(seq: number): boolean }>((set, get) => ({
  req: null,
  handled: 0,
  open: (r) => set({ req: { ...r, seq: Math.max(Date.now(), get().handled + 1) } }),
  take: (seq) => { if (seq <= get().handled) return false; set({ handled: seq }); return true; },
}));

/** The same web address (http://localhost:5173 and http://localhost:5173/ are; /#/page1 and /#/page2 aren't). */
export function sameAddress(a: string, b: string): boolean {
  try { return new URL(a).href === new URL(b).href; } catch { return a === b; }
}

/**
 * After picks went into the message box: the page reloads once Claude has worked on them. `after` is the newest event
 * id when they went in (event times come from the server's clock, ids don't care), `marks` are bits of that message
 * (its screenshot names, its first line) that show a prompt carried it, `at` is when, on this PC's clock.
 */
export interface PickWait {
  after: number; marks: string[]; at: number;
  /** Snap before (web/src/win/parts/beforeAfter.ts): any prompt of this session counts, not only one carrying `marks`. */
  any?: boolean;
  /** When the turn ends, the after picture is taken and the Before / after view opens (instead of a plain reload). */
  compare?: boolean;
}
/** A built pick message that couldn't go in the message box: kept so the owner can try again or copy it. */
export interface Unsent { text: string; count: number; why: string; copied: boolean; /** the picks it covers: cleared from the page once it is placed */ ids?: string[] }
export interface WinPicks { notes: Record<string, string>; wait: PickWait | null; unsent: Unsent | null }
export const NO_PICKS: WinPicks = { notes: {}, wait: null, unsent: null };

/**
 * Pick state that has to outlive the Browser window's component (it unmounts on a worksheet switch or a re-dock),
 * keyed by `${sessionId}:${winId}`: the owner's notes, the reload waiting for Claude, a message that couldn't be placed.
 */
export const useBrowserPicks = create<{ wins: Record<string, WinPicks>; patch(key: string, p: Partial<WinPicks> | ((cur: WinPicks) => Partial<WinPicks>)): void }>((set) => ({
  wins: {},
  patch: (key, p) => set((s) => {
    const cur = s.wins[key] ?? NO_PICKS;
    return { wins: { ...s.wins, [key]: { ...cur, ...(typeof p === 'function' ? p(cur) : p) } } };
  }),
}));

/** A wait that never saw its prompt (the owner didn't send the picks) ends after this. */
export const PICK_WAIT_MS = 30 * 60_000;

/** What shows that a prompt carried this pick message: its screenshot file names, else its first line. */
export function pickMarks(text: string): string[] {
  const shots = [...new Set(text.match(/pick-[\w-]+\.png/g) ?? [])];
  if (shots.length) return shots;
  const head = /^I picked [^\n]*? on \S+/.exec(text)?.[0];
  return head ? [head] : [];
}

/** A status that says a background job is over (lib/helperRules.ts on the server reads Stop's list the same way). */
const ENDED = /^(completed|complete|done|failed|killed|stopped|cancell?ed|error)$/i;

/**
 * Whether a Stop says its turn left work running in the background (Stop's background_tasks: a background agent, a workflow,
 * a command). A session that hands the change to a background agent ends its turn before the change is made (coordinator
 * sessions always do, 2026-11-23): the reload waits for a turn that ends with nothing left running, after that work reports.
 */
export function leftWorkRunning(payload: unknown): boolean {
  const bg = payload && typeof payload === 'object' ? (payload as { background_tasks?: unknown }).background_tasks : undefined;
  if (!Array.isArray(bg)) return false;
  return bg.some((t) => !!t && typeof t === 'object' && !ENDED.test(String((t as { status?: unknown }).status ?? '')));
}

/**
 * Where a pick wait stands: 'waiting' for the prompt that sends the picks, 'armed' (sent, Claude is working), 'reload'
 * (that turn stopped with nothing left running in the background), 'cancel' (that turn failed). Prompts that don't carry the picks don't count, except for a wait
 * Snap before started (`any`): the owner types that request himself, so the next prompt of the session counts.
 */
export function pickWaitState(events: readonly CwEvent[], sessionId: string, wait: PickWait): 'waiting' | 'armed' | 'reload' | 'cancel' {
  let armed = false;
  for (const e of events) {
    if (e.id <= wait.after || e.session_id !== sessionId) continue;
    if (e.kind === 'prompt') {
      if (!armed && wait.any) armed = true;
      else if (!armed && wait.marks.length) {
        const said = `${e.summary}\n${JSON.stringify(e.payload ?? '')}`;
        armed = wait.marks.some((m) => said.includes(m));
      }
    } else if (armed && e.kind === 'stop' && !leftWorkRunning(e.payload)) return 'reload';
    else if (armed && e.kind === 'stop_failure') return 'cancel';
  }
  return armed ? 'armed' : 'waiting';
}
