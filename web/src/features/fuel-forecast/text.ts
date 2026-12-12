import type { AccountForecast, Forecast, HowLine, Share } from './useForecast';

/** "25 min", "1 h 20 min". */
export function minText(m: number): string {
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

/** "about 25 to 60 minutes" (up to 90), "about 1 h 40 min to 2 h", "about 5 min". */
export function rangeText(fromMin: number, toMin: number): string {
  if (toMin <= fromMin) return `about ${minText(fromMin)}`;
  if (toMin <= 90) return `about ${fromMin} to ${toMin} minutes`;
  return `about ${minText(fromMin)} to ${minText(toMin)}`;
}

/** A time of day in the browser's own clock and zone: "2:10 PM". */
export const clockText = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** One line of the working with its times written in. */
export function howText(l: HowLine): string {
  return l.text.replace(/\{(\d+)\}/g, (_, i: string) => { const t = l.at?.[Number(i)]; return t === undefined ? '' : clockText(t); });
}

/** The pill's short text for the accounts that have a forecast, or null when none has: nothing shows then. */
export function pillText(accounts: AccountForecast[]): string | null {
  const shown = accounts.filter((a): a is AccountForecast & { forecast: Extract<Forecast, { show: true }> } => a.forecast.show);
  if (!shown.length) return null;
  const many = accounts.length > 1;
  return shown.map((a) => `${many ? `${a.name}: ` : ''}5-hour limit in ${rangeText(a.forecast.fromMin, a.forecast.toMin).replace('about ', '~')}`).join(' · ');
}

/** The full sentence, as the write-up words it: the range, when it resets, and who is working. */
export function sentence(a: AccountForecast, now: number, label: (s: Share) => string = (s) => s.project): string {
  const f = a.forecast;
  if (!f.show) return '';
  const resets = f.resetsAt > now ? ` and it resets in ${minText(Math.max(1, Math.round((f.resetsAt - now) / 60_000)))}` : '';
  const work = a.shares.length ? ` ${a.shares.length} session${a.shares.length === 1 ? ' is' : 's are'} working: ${a.shares.slice(0, 4).map((s) => `${label(s)} ${Math.round(s.share * 100)}%`).join(', ')}.` : '';
  return `At this rate the 5-hour limit runs out in ${rangeText(f.fromMin, f.toMin)}${f.capped ? ' (or it resets first)' : ''}${resets}.${work}`;
}
