import type { Ctx } from '../ctx.js';
import { limitsOf, type Limits } from './accountLimits.js';
import type { AccountId } from './accounts.js';

/** Two reset times closer than this are the same window (the readings come from two sources that round differently). */
export const SAME_WINDOW_MS = 10 * 60_000;
export const sameWindow = (a: number, b: number) => Math.abs(a - b) < SAME_WINDOW_MS;

/**
 * The readings the stop trusts. Any session can post a reading to `/api/mod/usage` (the shared hook key proves only "a
 * session on this box"), so a 0% or a past reset time from one session must never empty the window and drop every ceiling.
 * The stop therefore keeps, per account, the HIGHEST percent seen in the current 5-hour window:
 *  - a lower percent in the same window never lowers it (a window's percent only goes up);
 *  - a different reset time counts as a new window only once the old window has really passed AND the new reset time is
 *    between now and a little over 5 hours from now (WINDOW_MS); any other reading with a different reset time is ignored;
 *  - a new window opened by a session's reading is only a CANDIDATE until a trusted reading agrees (the `usage` poll, which
 *    CodeWorks runs itself): a trusted reading that disagrees replaces it, and between two candidate windows the higher
 *    percent wins. So one low reading right after a reset cannot keep a stop lifted once the next real reading arrives.
 * Honest limits: a session can still post a false high reading (that stops the account until the window resets or the person
 * lifts the ceiling); the first reading ever seen is taken as it comes; and between a false candidate and the next real reading
 * the stop reads the candidate.
 */
export const REAL_WINDOW_MS = 5 * 3_600_000;
/** The furthest ahead a new window's reset time may be: strictly less than the real window plus the same-window tolerance. */
export const WINDOW_MS = REAL_WINDOW_MS + SAME_WINDOW_MS / 2;
export const HIGHS_KEY = 'fuel-stop:highs';

export interface High {
  percent: number; resetsAt: number; at: number;
  /** Opened by a session's reading after a reset, not yet agreed by a trusted reading. */
  candidate?: boolean;
}
export type Highs = Partial<Record<AccountId, High>>;

const ok = (h: unknown): h is High => !!h && typeof h === 'object'
  && typeof (h as High).percent === 'number' && (h as High).percent >= 0 && (h as High).percent <= 100
  && Number.isFinite((h as High).resetsAt) && Number.isFinite((h as High).at);

/** The saved highs, each checked. */
export function parseHighs(raw: unknown): Highs {
  const out: Highs = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const a of ['1', '2'] as const) { const h = (raw as Record<string, unknown>)[a]; if (ok(h)) out[a] = { percent: h.percent, resetsAt: h.resetsAt, at: h.at, ...(h.candidate === true ? { candidate: true } : {}) }; }
  return out;
}

/** What the highest-seen record becomes with a new reading `l` at `now` (the same record when the reading changes nothing). */
export function observe(prev: High | undefined, l: Limits | null, now: number): High | undefined {
  const fh = l?.fiveHour;
  if (!fh || typeof fh.percent !== 'number' || !Number.isFinite(fh.percent) || fh.percent < 0 || fh.percent > 100) return prev;
  const at = l?.at ?? now;
  const trusted = l?.source === 'usage';
  const resets = Date.parse(fh.resetsAt);
  if (!Number.isFinite(resets)) {
    // No reset time: it can only be placed in the window already known.
    return prev && prev.resetsAt > now && fh.percent > prev.percent ? { ...prev, percent: fh.percent, at } : prev;
  }
  if (!prev) return { percent: fh.percent, resetsAt: resets, at };
  if (sameWindow(prev.resetsAt, resets)) {
    const { candidate: _was, ...rest } = prev;
    const percent = Math.max(prev.percent, fh.percent);
    // A trusted reading in the same window confirms a candidate; any other change keeps what it was.
    if (prev.candidate && trusted) return { ...rest, percent, at: percent > prev.percent ? at : prev.at };
    return percent > prev.percent ? { ...prev, percent, at } : prev;
  }
  const plausible = resets > now && resets <= now + WINDOW_MS;
  if (prev.candidate && plausible) {
    // Two windows that disagree: a trusted reading wins; between two session readings, the higher percent.
    if (trusted) return { percent: fh.percent, resetsAt: resets, at };
    return fh.percent > prev.percent ? { percent: fh.percent, resetsAt: resets, at, candidate: true } : prev;
  }
  if (prev.resetsAt <= now && plausible) return { percent: fh.percent, resetsAt: resets, at, ...(trusted ? {} : { candidate: true }) };
  return prev;
}

/** The trusted record as a reading the standing code understands. */
export function asLimits(h: High | undefined): Limits | null {
  return h ? { at: h.at, fiveHour: { percent: h.percent, resetsAt: new Date(h.resetsAt).toISOString() }, week: null, source: 'mod' } : null;
}

/* ------------------------------------------- the history (the Fuel forecast's, and any other reader's) ------------------------------------------- */

/**
 * A short history of the trusted record, per account and window: when the highest-seen percent was, and what it was. It is
 * built only from the record above, never from a single raw reading, so a false low reading adds nothing, and a candidate
 * window (not yet agreed by a trusted reading) adds nothing either. It starts afresh when the window changes.
 */
export interface Sample { at: number; percent: number; resetsAt: number }
export const HISTORY_KEY = 'fuel-readings:history';
export const KEEP_MS = 6 * 3_600_000;
export const MAX_SAMPLES = 120;
/** A reading that agrees with the record but adds nothing is kept as a "still the same" sample after this long, so a flat spell shows. */
export const HEARTBEAT_MS = 5 * 60_000;
export type Histories = Partial<Record<AccountId, Sample[]>>;

export function parseHistories(raw: unknown): Histories {
  const out: Histories = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const a of ['1', '2'] as const) {
    const list = (raw as Record<string, unknown>)[a];
    if (!Array.isArray(list)) continue;
    out[a] = list.filter((x): x is Sample => !!x && typeof x === 'object' && Number.isFinite((x as Sample).at) && Number.isFinite((x as Sample).resetsAt)
      && typeof (x as Sample).percent === 'number' && (x as Sample).percent >= 0 && (x as Sample).percent <= 100).slice(-MAX_SAMPLES);
  }
  return out;
}

/** The history after the record `rec` (and the raw reading `raw` it came from, if any) at `now`; the same list when nothing is added. */
export function nextHistory(prev: Sample[], rec: High | undefined, raw: Limits | null, now: number): Sample[] {
  if (!rec || rec.candidate) return prev;
  const last = prev[prev.length - 1];
  let out = prev;
  if (!last || !sameWindow(last.resetsAt, rec.resetsAt)) {
    out = [{ at: rec.at, percent: rec.percent, resetsAt: rec.resetsAt }];
  } else if (rec.percent > last.percent) {
    out = [...prev, { at: Math.max(rec.at, last.at + 1), percent: rec.percent, resetsAt: rec.resetsAt }];
  } else {
    const fh = raw?.fiveHour;
    const r = fh ? Date.parse(fh.resetsAt) : NaN;
    // Only a reading that agrees with the record (same window, not lower) can say "still the same"; a lower one says nothing.
    if (raw && fh && Number.isFinite(r) && sameWindow(r, rec.resetsAt) && fh.percent >= rec.percent && raw.at - last.at >= HEARTBEAT_MS) {
      out = [...prev, { at: raw.at, percent: rec.percent, resetsAt: rec.resetsAt }];
    }
  }
  if (out === prev) return prev;
  const kept = out.filter((x) => x.at >= now - KEEP_MS).slice(-MAX_SAMPLES);
  return kept.length ? kept : out.slice(-1);
}

/* ------------------------------------------- on a Ctx ------------------------------------------- */

const seenRaw = new WeakMap<object, Partial<Record<AccountId, Limits | null>>>();

/**
 * Take the account's latest raw reading into the trusted record and its history. Idempotent: call it whenever a reading
 * arrives and before any decision. Returns the trusted record.
 */
export function observeAccount(ctx: Pick<Ctx, 'kv' | 'snapshot'>, account: AccountId, now = Date.now()): High | undefined {
  const raw = limitsOf(ctx as Ctx, account);
  const highs = parseHighs(ctx.kv.get<unknown>(HIGHS_KEY, null));
  const prev = highs[account];
  const next = observe(prev, raw, now);
  if (next && next !== prev) ctx.kv.set(HIGHS_KEY, { ...highs, [account]: next });
  // The history is looked at only when there is something new: a different raw reading, or a changed record.
  const seen = seenRaw.get(ctx) ?? {};
  if (next !== prev || seen[account] !== raw) {
    seenRaw.set(ctx, { ...seen, [account]: raw });
    const hs = parseHistories(ctx.kv.get<unknown>(HISTORY_KEY, null));
    const list = hs[account] ?? [];
    const grown = nextHistory(list, next, raw, now);
    if (grown !== list) ctx.kv.set(HISTORY_KEY, { ...hs, [account]: grown });
  }
  return next;
}

/** The trusted reading for an account (the highest percent seen in its current window), as a Limits. */
export function trustedReading(ctx: Pick<Ctx, 'kv' | 'snapshot'>, account: AccountId, now = Date.now()): Limits | null {
  return asLimits(observeAccount(ctx, account, now));
}

/** The history of the account's current window (oldest first). */
export function historyOf(ctx: Pick<Ctx, 'kv'>, account: AccountId): Sample[] {
  return parseHistories(ctx.kv.get<unknown>(HISTORY_KEY, null))[account] ?? [];
}

/** Drop history older than KEEP_MS (the hourly prune). Returns how many samples went. */
export function pruneHistory(ctx: Pick<Ctx, 'kv'>, now = Date.now()): number {
  const hs = parseHistories(ctx.kv.get<unknown>(HISTORY_KEY, null));
  let n = 0;
  for (const a of ['1', '2'] as const) {
    const list = hs[a];
    if (!list) continue;
    const kept = list.filter((x) => x.at >= now - KEEP_MS);
    if (kept.length !== list.length) { n += list.length - kept.length; hs[a] = kept; }
  }
  if (n) ctx.kv.set(HISTORY_KEY, hs);
  return n;
}
