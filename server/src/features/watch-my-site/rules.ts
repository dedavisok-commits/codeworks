/**
 * Watch my site, the rules as pure functions so they are tested with made-up times.
 * A site is down after FAILS_TO_DOWN failed checks in a row (one slow answer is noise) and up again at the first good one.
 * A job is late when its period plus its grace has passed since its last heartbeat (or its creation). Only a heartbeat clears a late
 * mark, never a restart. If CodeWorks itself was off when a job's call was due, that job gets a fresh window from the restart.
 */
export const FAILS_TO_DOWN = 3;
export const MIN_EVERY_MIN = 1;
export const MAX_EVERY_MIN = 60;
export const DEFAULT_EVERY_MIN = 5;
export const MIN_PERIOD_MIN = 1;
export const MAX_PERIOD_MIN = 7 * 24 * 60;
export const MAX_GRACE_MIN = 24 * 60;
export const MAX_SITES = 20;
export const MAX_JOBS = 20;
export const MINUTE = 60_000;

export type SiteState = 'unknown' | 'up' | 'down';
export interface SiteRun { state: SiteState; fails: number; since: number }

/** The site's state after one more check. `since` moves only when the state changes. */
export function stepSite(prev: SiteRun, ok: boolean, now: number): SiteRun {
  if (ok) return prev.state === 'up' ? { ...prev, fails: 0 } : { state: 'up', fails: 0, since: now };
  const fails = prev.fails + 1;
  if (prev.state === 'down') return { ...prev, fails };
  if (fails >= FAILS_TO_DOWN) return { state: 'down', fails, since: now };
  return { state: prev.state, fails, since: prev.since };
}

/** windowFrom: the start of a fresh window an earlier restart gave the job (kept, so a later restart can't take it back). */
export interface JobTimes { createdAt: number; lastBeat: number | null; periodMin: number; graceMin: number; windowFrom?: number | null }

/** The stretch when CodeWorks was not running: from the last time a pass ran to the moment this watcher started. */
export interface Gap { from: number; to: number }

/**
 * The moment the job becomes late if nothing arrives: its newest mark (last heartbeat, else its creation) plus period plus grace.
 * The one exception is a job whose expected beat, with its grace, overlapped the gap when CodeWorks was off: its call could not
 * have been heard, so it gets a fresh window from the start (start + period + grace). A restart on any other day moves nothing,
 * so a job that stopped running is late on time even when CodeWorks restarts every day.
 */
export function dueAt(j: JobTimes, gap: Gap): number {
  const from = freshFrom(j, gap);
  return (from ?? Math.max(j.lastBeat ?? 0, j.createdAt, j.windowFrom ?? 0)) + (j.periodMin + j.graceMin) * MINUTE;
}

/** The start of the fresh window this gap gives the job (the restart), or null when the gap moves nothing for it. */
export function freshFrom(j: JobTimes, gap: Gap): number | null {
  const ref = Math.max(j.lastBeat ?? 0, j.createdAt, j.windowFrom ?? 0);
  const expected = ref + j.periodMin * MINUTE;
  const expectedEnd = expected + j.graceMin * MINUTE;
  return expected <= gap.to && expectedEnd > gap.from ? gap.to : null;
}

export const isLate = (j: JobTimes, gap: Gap, now: number): boolean => now > dueAt(j, gap);

/** Whole minutes, clamped into [lo, hi]; null when it isn't a number. */
export function clampMinutes(v: unknown, lo: number, hi: number): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return Math.min(hi, Math.max(lo, Math.round(v)));
}
