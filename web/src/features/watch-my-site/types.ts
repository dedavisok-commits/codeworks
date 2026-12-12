export interface SiteRow { id: string; name: string; url: string; everyMin: number; state: 'unknown' | 'up' | 'down'; fails: number; since: number; lastCheck: number | null; lastStatus: number | null; lastMs: number | null; lastError: string | null }
export interface JobRow { id: string; name: string; periodMin: number; graceMin: number; lastBeat: number | null; late: boolean; lateSince: number | null; dueAt: number }
export interface LogRow { at: number; what: string; text: string }
export interface Watch { now: number; limits: { sites: number; jobs: number }; sites: SiteRow[]; jobs: JobRow[]; log: LogRow[] }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';
/** The server's answer, checked so a partial one never throws in the card. */
export function isWatch(v: unknown): v is Watch {
  if (!isObj(v) || !Array.isArray(v.sites) || !Array.isArray(v.jobs) || !Array.isArray(v.log) || !isObj(v.limits)) return false;
  return v.sites.every((s) => isObj(s) && typeof s.id === 'string' && typeof s.url === 'string' && typeof s.state === 'string')
    && v.jobs.every((j) => isObj(j) && typeof j.id === 'string' && typeof j.name === 'string' && typeof j.periodMin === 'number')
    && v.log.every((l) => isObj(l) && typeof l.at === 'number' && typeof l.text === 'string');
}

export const hostOf = (url: string): string => { try { return new URL(url).host; } catch { return url; } };

/** Minutes in words: 5 minutes, 2 hours, 3 days. */
export function words(min: number): string {
  if (min % 1440 === 0) { const d = min / 1440; return `${d} day${d === 1 ? '' : 's'}`; }
  if (min % 60 === 0) { const h = min / 60; return `${h} hour${h === 1 ? '' : 's'}`; }
  return `${min} minute${min === 1 ? '' : 's'}`;
}
