import { dueAt, MINUTE, type Gap } from './rules.js';
import type { Job, Site } from './store.js';

export interface WatchAlert { key: string; kind: 'site' | 'job'; level: 'error' | 'warn'; text: string; detail: string; since: number }

const clock = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
const hostOf = (url: string): string => { try { return new URL(url).host; } catch { return url; } };

/** The alerts that hold now (not set aside with Not now): a site that is down, a job that is late. */
export function alertsOf(sites: Site[], jobs: Job[]): WatchAlert[] {
  const out: WatchAlert[] = [];
  for (const s of sites) {
    if (s.state !== 'down' || s.dismissed) continue;
    out.push({
      key: `watch-my-site:site:${s.id}`, kind: 'site', level: 'error', since: s.since,
      text: `${s.name || hostOf(s.url)} is not answering`,
      detail: `${s.url} failed ${s.fails} checks in a row, since ${clock(s.since)}${s.lastError ? ` (${s.lastError})` : ''}. CodeWorks asks from inside this server, so a visitor outside may see something different, and if the whole server is down nothing is asked and nothing is told.`,
    });
  }
  for (const j of jobs) {
    if (!j.late || j.dismissed) continue;
    out.push({
      key: `watch-my-site:job:${j.id}`, kind: 'job', level: 'error', since: j.lateSince ?? j.created,
      text: `${j.name} did not check in`,
      detail: `Expected every ${j.periodMin} minutes plus ${j.graceMin} of grace; ${j.lastBeat ? `last heard ${clock(j.lastBeat)}` : 'not heard since it was added'}. The job may not have run, or may have failed before it called in.`,
    });
  }
  return out;
}

/** For the card: when a job will be late if nothing arrives. */
export const jobDue = (j: Job, gap: Gap): number => dueAt({ createdAt: j.created, lastBeat: j.lastBeat, periodMin: j.periodMin, graceMin: j.graceMin, windowFrom: j.windowFrom }, gap);
export const minutes = (ms: number): number => Math.round(ms / MINUTE);
