/**
 * Claude's track record with its time estimates (the feature "Track record for Claude's time estimates"). Pure functions.
 *
 * Each step Claude ticks in its step checklist, with an ETA line and timed by CodeWorks, is kept beside the work time it
 * really took: a history that outlives the checklist (which is replaced for every new task). From the last 20 of them
 * comes one number, how many times their estimates they took in all, and how many finished within their estimate. That
 * number gives a second figure beside Claude's own ETA ("at that track record: about 16 min"), never in its place.
 *
 * Also kept: each time CodeWorks had to remind Claude about its checklist (the bridge mod's mid-turn reminders and its
 * end-of-turn nudge), which otherwise only Claude ever sees.
 */

/** One timed step (or a run of steps ticked together, whose work time is counted as one) with its estimate. */
export interface TrackEntry {
  /** The list and the step it came from, so a step ticked again replaces its own entry. */
  id: string;
  /** When it was ticked. */
  at: number;
  text: string;
  /** Claude's estimate (for a run ticked together: their estimates added up). */
  estimateMin: number;
  /** The work time it really took. */
  workMin: number;
  /** How many steps it covers (more than 1 for steps ticked together). */
  steps: number;
  sessionId: string;
  project: string;
}

export type ReminderKind = 'mid-turn' | 'end-of-turn';
/** A reminder CodeWorks' bridge mod gave Claude about its checklist. */
export interface Reminder { at: number; sessionId: string; project: string; kind: ReminderKind; reasons: string[] }

/** What the To-do & plan window shows. */
export interface TrackView {
  /** Timed steps the record is worked out from: the last TRACK_OF (fewer while there are fewer). */
  count: number;
  /** Their work time divided by their estimates, to one decimal; null when there are none. */
  ratio: number | null;
  /** How many of them took no longer than their estimate. */
  within: number;
  /** Enough of them (MIN_TRACK) for the second figure beside Claude's estimates. */
  enough: boolean;
  /** The current task's work left at that track record; null when not enough, or an open step has no estimate. */
  etaMin: number | null;
  /** Kept timed steps, newest first (the first `count` are the ones counted). */
  steps: TrackEntry[];
  /** This session's reminders, newest first. */
  reminders: Reminder[];
}

/** The record is worked out from this many of the latest timed steps. */
export const TRACK_OF = 20;
/** The second figure needs at least this many timed steps behind it. */
export const MIN_TRACK = 5;
/** How many timed steps and reminders are kept (all sessions together). */
export const MAX_ENTRIES = 200;
export const MAX_REMINDERS = 200;
/** How many of each the window lists. */
export const SHOW_ENTRIES = 50;
export const SHOW_REMINDERS = 50;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');

/** A kept entry as read back from the store (anything malformed is dropped). */
export function readEntries(x: unknown): TrackEntry[] {
  if (!Array.isArray(x)) return [];
  return x.flatMap((e): TrackEntry[] => {
    if (!e || typeof e !== 'object') return [];
    const o = e as Record<string, unknown>;
    if (!str(o.id) || !isNum(o.at) || !isNum(o.estimateMin) || o.estimateMin <= 0 || !isNum(o.workMin) || o.workMin < 0) return [];
    return [{ id: str(o.id, 600), at: o.at, text: str(o.text), estimateMin: o.estimateMin, workMin: o.workMin, steps: isNum(o.steps) && o.steps >= 1 ? Math.round(o.steps) : 1, sessionId: str(o.sessionId, 64), project: str(o.project, 200) }];
  });
}

export function readReminders(x: unknown): Reminder[] {
  if (!Array.isArray(x)) return [];
  return x.flatMap((r): Reminder[] => {
    if (!r || typeof r !== 'object') return [];
    const o = r as Record<string, unknown>;
    if (!isNum(o.at) || (o.kind !== 'mid-turn' && o.kind !== 'end-of-turn')) return [];
    const reasons = Array.isArray(o.reasons) ? o.reasons.map((s) => str(s)).filter(Boolean).slice(0, 4) : [];
    return [{ at: o.at, sessionId: str(o.sessionId, 64), project: str(o.project, 200), kind: o.kind, reasons }];
  });
}

/** Add an entry (replacing one with the same id: a step unticked and ticked again), oldest first, keeping the last `max`. */
export function withEntry(entries: TrackEntry[], e: TrackEntry, max = MAX_ENTRIES): TrackEntry[] {
  const out = entries.filter((x) => x.id !== e.id);
  out.push(e);
  out.sort((a, b) => a.at - b.at);
  return out.slice(-max);
}

/** The record over the latest TRACK_OF entries: how many, work over estimates, how many within their estimate. */
export function trackOf(entries: TrackEntry[]): { count: number; ratio: number | null; within: number } {
  const last = [...entries].sort((a, b) => a.at - b.at).slice(-TRACK_OF);
  const est = last.reduce((s, e) => s + e.estimateMin, 0);
  const work = last.reduce((s, e) => s + e.workMin, 0);
  return {
    count: last.length,
    // Rounded to one decimal, and the figures beside Claude's estimates use the same number, so they can be checked by hand.
    ratio: last.length && est > 0 ? Math.max(0.1, Math.round((work / est) * 10) / 10) : null,
    within: last.filter((e) => e.workMin <= e.estimateMin).length,
  };
}

/** One step's estimate at that track record: Claude's estimate times the ratio (never under 1 min). */
export const atTrack = (estimateMin: number, ratio: number) => Math.max(1, Math.round(estimateMin * ratio));

/**
 * The current task's work left at that track record: each open step that doesn't wait on the owner, its estimate times the
 * ratio, less the work the running step has had. Null when any of those steps has no estimate (Claude's figure then mixes
 * in the recent pace, which the record says nothing about) or there are none.
 */
export function trackEta(steps: Array<{ done: boolean; current: boolean; estimateMin: number | null; workMin: number | null; waitsOnOwner: boolean }>, ratio: number): number | null {
  const open = steps.filter((s) => !s.done && !s.waitsOnOwner);
  if (!open.length || open.some((s) => s.estimateMin === null)) return null;
  const sum = open.reduce((t, s) => t + Math.max(0, (s.estimateMin ?? 0) * ratio - (s.current ? s.workMin ?? 0 : 0)), 0);
  return Math.max(1, Math.round(sum));
}
