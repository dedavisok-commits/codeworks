import type { AccountStatus, FuelStatus, Standing } from './useFuel';

/** What every place that shows a ceiling says about what it is (the write-up's honesty lines). */
export const HONEST = "This is a local stop on your own numbers, not a limit set by Claude's servers. A reading can be minutes old, so a long turn may run over by what one turn uses. It is a net against slips, not a guarantee, and a stop on the main thread may not stop every background helper.";
export const NO_FIVE_HOUR = 'Your plan has no 5-hour limit, so there is nothing for this ceiling to act on.';
export const NOT_ACTING = "No reading of your 5-hour limit yet, so this ceiling can't act.";

/** The words for the worst thing across accounts: what the top-bar pill shows, or '' for nothing to show. */
export function pillOf(s: FuelStatus | null): { text: string; level: 'over' | 'warn' } | null {
  if (!s) return null;
  const over = s.accounts.find((a) => a.standing?.state === 'over');
  if (over) return { level: 'over', text: `Paused: over budget · ${labelOf(s, over)} ${Math.round(over.standing!.used ?? 0)}% of ${over.standing!.ceiling}%` };
  if (s.paused.length) return { level: 'over', text: 'Paused: over budget' };
  const warn = s.accounts.find((a) => a.standing?.state === 'warn');
  if (warn) return { level: 'warn', text: `Fuel: ${labelOf(s, warn)} ${Math.round(warn.standing!.used ?? 0)}% of ${warn.standing!.ceiling}% ceiling` };
  return null;
}

/** "5h" with one account, "Main 5h" / "claude2 5h" with two. */
export function labelOf(s: Pick<FuelStatus, 'accounts'>, a: Pick<AccountStatus, 'name'>): string {
  return s.accounts.length > 1 ? `${a.name} 5h` : '5h';
}

/** A short plain line for a standing: "91% of the 5-hour limit, ceiling 90%". */
export function standingLine(st: Standing | null): string {
  if (!st) return 'No ceiling.';
  if (st.state === 'no-reading') return st.noWindow ? NO_FIVE_HOUR : NOT_ACTING;
  const used = st.used === null ? '?' : `${Math.round((st.used ?? 0) * 10) / 10}`;
  const part = st.kind === 'account' ? `${used}% of the 5-hour limit, ceiling ${st.ceiling}%` : `${used} points used, ceiling ${st.ceiling} points`;
  return st.state === 'lifted' ? `${part} (lifted until the window resets)` : part;
}

/** A ceiling box's text as a whole number 1 to 100, else null. */
export function parseCeiling(v: string): number | null {
  const n = Number(v.trim());
  return v.trim() !== '' && Number.isInteger(n) && n >= 1 && n <= 100 ? n : null;
}
