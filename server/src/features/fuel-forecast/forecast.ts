import type { Sample } from '../../services/fuelReadings.js';

/**
 * The Fuel forecast's arithmetic, pure. From the trusted history of one account's current 5-hour window it works
 * out how fast the percent is rising over the last 15, 30 and 60 minutes, and from the slowest and the fastest of those how
 * long until 100%. It gives a RANGE, never one number: readings arrive when a turn ends and the percent moves in steps. It
 * shows nothing unless the earliest end of the range comes before the window resets, and nothing when it has too little to go on.
 */
export const SPANS_MIN = [15, 30, 60] as const;
/** A rate needs at least this long between its first and last reading. */
export const MIN_SPAN_MS = 5 * 60_000;
/** The newest reading may be at most this old, else the rate says nothing about now. */
export const STALE_MS = 30 * 60_000;
/** The range is kept at least this wide (late end / early end): readings come in steps, so a narrow range would claim too much. */
export const MIN_WIDTH = 1.5;
const MIN = 60_000;

export interface Rate { spanMin: number; perMin: number; from: Sample; to: Sample }

export type Why = 'no-readings' | 'one-reading' | 'window-ended' | 'full' | 'stale' | 'not-rising' | 'resets-first' | 'resets-now';

export type Forecast =
  | { show: true; fromMin: number; toMin: number; percent: number; resetsAt: number; readingAt: number; rates: Rate[]; widened: boolean; /** The late end was cut at the reset: the window may reset before the limit runs out. */ capped: boolean }
  | { show: false; why: Why };

const round5 = (m: number) => Math.max(5, Math.round(m / 5) * 5);

export function forecastOf(samples: Sample[], now: number): Forecast {
  if (!samples.length) return { show: false, why: 'no-readings' };
  const last = samples[samples.length - 1];
  if (last.resetsAt <= now) return { show: false, why: 'window-ended' };
  if (last.percent >= 100) return { show: false, why: 'full' };
  if (samples.length < 2) return { show: false, why: 'one-reading' };
  if (now - last.at > STALE_MS) return { show: false, why: 'stale' };
  const rates: Rate[] = [];
  for (const spanMin of SPANS_MIN) {
    const inside = samples.filter((s) => s.at >= now - spanMin * MIN);
    const from = inside[0];
    if (!from || from === last || last.at - from.at < MIN_SPAN_MS) continue;
    const perMin = (last.percent - from.percent) / ((last.at - from.at) / MIN);
    if (perMin > 0) rates.push({ spanMin, perMin, from, to: last });
  }
  if (!rates.length) return { show: false, why: 'not-rising' };
  const remaining = 100 - last.percent;
  const fast = Math.max(...rates.map((r) => r.perMin));
  const slow = Math.min(...rates.map((r) => r.perMin));
  const early = remaining / fast; // minutes from the last reading
  let late = remaining / slow;
  const widened = late < early * MIN_WIDTH;
  if (widened) late = early * MIN_WIDTH;
  // The earliest end falls after the reset: the window resets first, nothing to warn about.
  if (last.at + early * MIN > last.resetsAt) return { show: false, why: 'resets-first' };
  const age = (now - last.at) / MIN;
  const fromMin = Math.max(0, early - age);
  // The late end is never after the reset: past it the window is new. When it was cut there, the card says "or it resets first".
  const untilReset = Math.max(0, (last.resetsAt - now) / MIN);
  // Under a minute to the reset: no whole minute is left to show (never "about 0 minutes").
  if (untilReset < 1) return { show: false, why: 'resets-now' };
  const capped = late - age > untilReset;
  const toMin = Math.max(0, capped ? untilReset : late - age);
  // Rounded to 5 minutes (at least 5), but never past the reset either: then the whole minutes left before it.
  const atMost = Math.floor(untilReset);
  const from5 = Math.min(round5(fromMin), atMost);
  return { show: true, fromMin: from5, toMin: Math.min(Math.max(round5(toMin), round5(fromMin)), atMost), percent: last.percent, resetsAt: last.resetsAt, readingAt: last.at, rates, widened, capped };
}

/** Plain words for why nothing shows (the "how was this worked out" popover says it when asked). */
export const WHY_TEXT: Record<Why, string> = {
  'no-readings': 'No reading of this 5-hour limit yet.',
  'one-reading': 'Only one reading so far in this window, so there is no rate to work out yet.',
  'window-ended': 'This window has ended; the next one starts empty.',
  full: 'The 5-hour limit is already used up.',
  stale: 'The newest reading is more than 30 minutes old, so it says nothing about now.',
  'not-rising': 'Usage has not risen over the last hour, so there is nothing to project.',
  'resets-first': 'At this rate the window resets before the limit would run out.',
  'resets-now': 'The window resets in under a minute.',
};
