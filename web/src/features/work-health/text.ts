import type { CountRow, TestsRow, TimeRow, Trend } from './types';

/** The words Work health uses (pure, so the tests can read them). Nothing here says good or bad. */

export const NOT_ENOUGH = 'not enough data';

/** "Oct 26" for the week whose Monday is "2026-10-26". */
export function weekLabel(week: string): string {
  const [y, m, d] = week.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function minutesText(min: number): string {
  if (min < 1) return `${Math.max(1, Math.round(min * 60))} s`;
  if (min < 90) return `${Math.round(min)} min`;
  const h = min / 60;
  return `${h < 10 ? Math.round(h * 10) / 10 : Math.round(h)} h`;
}

export function timeCell(r: TimeRow): string {
  if (r.median === null) return r.n ? `${NOT_ENOUGH} (${r.n})` : '';
  return `${minutesText(r.median)} (middle half ${minutesText(r.low ?? r.median)} to ${minutesText(r.high ?? r.median)}), ${r.n} turns`;
}

export function testsCell(r: TestsRow): string {
  if (!r.withTests && !r.noTests) return '';
  const none = r.noTests ? `; ${r.noTests} with no tests run` : '';
  if (r.share === null) return `${NOT_ENOUGH} (${r.withTests} with tests)${none}`;
  return `${Math.round(r.share * 100)}% of ${r.withTests} turns with tests ended with them passing${none}`;
}

export function countCell(r: CountRow): string { return r.n ? String(r.n) : ''; }

const TREND_WORDS: Record<'time' | 'share', Record<'up' | 'down' | 'flat', string>> = {
  time: { up: 'longer than in the weeks before', down: 'shorter than in the weeks before', flat: 'about the same as in the weeks before' },
  share: { up: 'higher than in the weeks before', down: 'lower than in the weeks before', flat: 'about the same as in the weeks before' },
};
/** "This week: longer than in the weeks before", or "Trend: not enough data". */
export function trendText(t: Trend, kind: 'time' | 'share', minWeeks: number): string {
  return t ? `Latest week: ${TREND_WORDS[kind][t]}.` : `Trend: ${NOT_ENOUGH} (it needs ${minWeeks} weeks that each have enough).`;
}

/** The longest value a row's bar is drawn against. */
export function barShare(value: number | null, max: number): number {
  if (value === null || !(max > 0)) return 0;
  return Math.max(0.03, Math.min(1, value / max));
}
