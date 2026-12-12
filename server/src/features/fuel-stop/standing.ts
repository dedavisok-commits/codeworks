import type { Limits } from '../../services/accountLimits.js';
import { SAME_WINDOW_MS, sameWindow } from '../../services/fuelReadings.js';
import type { AccountId } from './state.js';

export { SAME_WINDOW_MS, sameWindow };

/**
 * Where a ceiling stands against the last reading of the account's 5-hour window. Pure: the readings are percents the
 * account reported (from the bridge at the end of each turn, or the /usage poll), so the number can be minutes old.
 * A session ceiling is how far the account's percent has risen since the ceiling began, which counts other sessions on
 * the same account too: it stops early rather than late.
 */
export const WARN_AT = 0.8;

export type StandingState = 'ok' | 'warn' | 'over' | 'lifted' | 'no-reading';

export interface Ceiling {
  kind: 'account' | 'session';
  account: AccountId;
  /** Percent (account) or percentage points (session). */
  value: number;
  liftedUntil?: number;
  baseline?: { percent: number; resetsAt: number };
}

export interface Standing {
  state: StandingState;
  kind: 'account' | 'session';
  account: AccountId;
  ceiling: number;
  /** Percent of the window (account) or points used since the ceiling began (session); null with no reading. */
  used: number | null;
  /** When the window resets (ms), if the reading said. */
  resetsAt: number | null;
  /** When the reading was taken (ms). */
  readingAt: number | null;
  /** The reading's window has already ended: the new one is taken to be empty until a reading says otherwise. */
  windowEnded: boolean;
  /** A session ceiling that has no baseline yet (no reading when it began). */
  noBaseline: boolean;
  /** No reading because the plan has no 5-hour limit (the latest reading has a weekly window only), not because nothing was read. */
  noWindow?: boolean;
}


export function standingOf(c: Ceiling, reading: Limits | null, now: number): Standing {
  const base: Standing = { state: 'no-reading', kind: c.kind, account: c.account, ceiling: c.value, used: null, resetsAt: null, readingAt: reading?.at ?? null, windowEnded: false, noBaseline: false };
  const fh = reading?.fiveHour;
  if (!fh || typeof fh.percent !== 'number' || !Number.isFinite(fh.percent)) return base;
  const resets = Date.parse(fh.resetsAt);
  const resetsAt = Number.isFinite(resets) ? resets : null;
  base.resetsAt = resetsAt;
  let used: number;
  if (resetsAt !== null && resetsAt <= now) {
    // The reading's window is over: the new one starts empty. A used-up window with no reset time can't be told apart, so it stays as read.
    used = 0;
    base.windowEnded = true;
  } else if (c.kind === 'account') {
    used = fh.percent;
  } else if (!c.baseline) {
    return { ...base, noBaseline: true, state: 'no-reading' };
  } else {
    used = resetsAt !== null && !sameWindow(c.baseline.resetsAt, resetsAt) ? fh.percent : Math.max(0, fh.percent - c.baseline.percent);
  }
  const raw: StandingState = used >= c.value ? 'over' : used >= c.value * WARN_AT ? 'warn' : 'ok';
  const lifted = c.liftedUntil !== undefined && now < c.liftedUntil;
  return { ...base, used, state: raw === 'over' && lifted ? 'lifted' : raw };
}

const RANK: Record<StandingState, number> = { over: 4, warn: 3, 'no-reading': 2, lifted: 1, ok: 0 };
/** The standing that matters most: over, then warn, then no reading, then lifted, then ok. */
export function worst(list: Standing[]): Standing | null {
  let best: Standing | null = null;
  for (const s of list) if (!best || RANK[s.state] > RANK[best.state]) best = s;
  return best;
}
