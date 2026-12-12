/**
 * Work health, the pure part: weeks, medians, and the rules for "not enough data". Nothing here reads a file or the
 * clock. Trends only: no targets, no scores, no good or bad.
 *
 * The rules (the owner's, and the write-up's):
 *  - A number is shown only from MIN_ITEMS items in its week (the track record's MIN_TRACK). Below that the week says "not enough data".
 *  - A trend is said only when MIN_TREND_WEEKS weeks each have enough items.
 *  - Times are shown as the middle half of the values (the 25th to the 75th percentile) around the median, never an average.
 *  - A week runs Monday 00:00 to the next Monday 00:00 in this server's time.
 */

export const MIN_ITEMS = 5;
export const MIN_TREND_WEEKS = 3;
export const WEEKS_SHOWN = 12;
/** How long samples are kept: 26 weeks. */
export const KEEP_WEEKS = 26;
/** A gap from Claude stopping to the next prompt longer than this is not "waiting on you" (a weekend, an abandoned session). */
export const MAX_WAIT_MS = 24 * 3600_000;
/** The trend's threshold: a change of the latest week's median against the earlier weeks' of more than this share is "longer" or "shorter". */
export const TREND_SHARE = 0.2;

export type SampleKind = 'done' | 'wait' | 'tests-pass' | 'tests-fail' | 'tests-none' | 'restore' | 'not-yet';
export const SAMPLE_KINDS: readonly SampleKind[] = ['done', 'wait', 'tests-pass', 'tests-fail', 'tests-none', 'restore', 'not-yet'];

export interface Sample { kind: SampleKind; at: number; value: number; ref: string }

/** Monday 00:00 (this server's time) of the week `ts` is in, as milliseconds. Weeks are always counted by calendar date (addWeeks), never by 7 x 24 hours. */
export function weekStart(ts: number): number {
  const d = new Date(ts);
  const day = (d.getDay() + 6) % 7; // Monday = 0
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - day).getTime();
}
const pad = (n: number) => String(n).padStart(2, '0');
/** The week's name: the date of its Monday, "2026-10-26". */
export function weekName(startMs: number): string {
  const d = new Date(startMs);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
/** The Monday 00:00 that is `n` weeks after (negative: before) the Monday `startMs`, by calendar dates, so a clock change in between never moves it. */
export function addWeeks(startMs: number, n: number): number {
  const d = new Date(startMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7 * n).getTime();
}

/** The names of the last `n` weeks up to the one `now` is in, oldest first. */
export function lastWeeks(now: number, n = WEEKS_SHOWN): string[] {
  const out: string[] = [];
  const start = weekStart(now);
  for (let i = n - 1; i >= 0; i--) out.push(weekName(addWeeks(start, -i)));
  return out;
}

/** The value at share `p` (0 to 1) of an ascending list, by linear steps between neighbours. */
export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 1) return sorted[0];
  const at = (sorted.length - 1) * p;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

export interface Spread { n: number; median: number; low: number; high: number }
/** The median and the middle half of the values; null for fewer than MIN_ITEMS of them. */
export function spread(values: number[]): Spread | null {
  if (values.length < MIN_ITEMS) return null;
  const s = [...values].sort((a, b) => a - b);
  return { n: s.length, median: percentile(s, 0.5), low: percentile(s, 0.25), high: percentile(s, 0.75) };
}

export interface TimeRow { week: string; n: number; median: number | null; low: number | null; high: number | null }
export interface TestsRow { week: string; withTests: number; passed: number; noTests: number; share: number | null }
export interface CountRow { week: string; n: number }

/** Per week, the values of one kind (in `unit` divisions of their stored milliseconds), for the weeks named. */
export function timeRows(samples: Sample[], kind: SampleKind, weeks: string[], unitMs = 60_000): TimeRow[] {
  const by = new Map<string, number[]>();
  for (const s of samples) if (s.kind === kind) { const w = weekName(weekStart(s.at)); (by.get(w) ?? by.set(w, []).get(w)!).push(s.value / unitMs); }
  return weeks.map((week) => {
    const v = by.get(week) ?? [];
    const sp = spread(v);
    return { week, n: v.length, median: sp?.median ?? null, low: sp?.low ?? null, high: sp?.high ?? null };
  });
}

/** Per week: of the turns that ran a test command, how many ended with it passing; turns with none are counted apart. */
export function testsRows(samples: Sample[], weeks: string[]): TestsRow[] {
  const acc = new Map<string, { pass: number; fail: number; none: number }>();
  for (const s of samples) {
    if (s.kind !== 'tests-pass' && s.kind !== 'tests-fail' && s.kind !== 'tests-none') continue;
    const w = weekName(weekStart(s.at));
    const a = acc.get(w) ?? acc.set(w, { pass: 0, fail: 0, none: 0 }).get(w)!;
    if (s.kind === 'tests-pass') a.pass++; else if (s.kind === 'tests-fail') a.fail++; else a.none++;
  }
  return weeks.map((week) => {
    const a = acc.get(week) ?? { pass: 0, fail: 0, none: 0 };
    const withTests = a.pass + a.fail;
    return { week, withTests, passed: a.pass, noTests: a.none, share: withTests >= MIN_ITEMS ? a.pass / withTests : null };
  });
}

export function countRows(items: Array<{ at: number }>, weeks: string[]): CountRow[] {
  const by = new Map<string, number>();
  for (const i of items) { const w = weekName(weekStart(i.at)); by.set(w, (by.get(w) ?? 0) + 1); }
  return weeks.map((week) => ({ week, n: by.get(week) ?? 0 }));
}

/**
 * A trend in plain words from one value per week (null where there is not enough data): needs MIN_TREND_WEEKS weeks with a
 * value, the latest of them in the last two weeks shown; compares the latest value with the median of the earlier ones. A change
 * of more than TREND_SHARE is `up` or `down`, else `flat`. null: not enough data.
 */
export function trend(values: Array<number | null>): 'up' | 'down' | 'flat' | null {
  const have = values.map((v, i) => ({ v, i })).filter((x): x is { v: number; i: number } => x.v !== null);
  if (have.length < MIN_TREND_WEEKS) return null;
  if (have[have.length - 1].i < values.length - 2) return null; // the latest figure is old: nothing to say about now
  const latest = have[have.length - 1].v;
  const before = [...have.slice(0, -1).map((x) => x.v)].sort((a, b) => a - b);
  const ref = percentile(before, 0.5);
  if (ref === 0) return latest === 0 ? 'flat' : 'up';
  const change = (latest - ref) / Math.abs(ref);
  return change > TREND_SHARE ? 'up' : change < -TREND_SHARE ? 'down' : 'flat';
}
