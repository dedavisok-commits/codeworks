import { WATCHED_SERVICES, type Sample } from './sample.js';

/**
 * The alert rules of the health history: pure functions over stored readings, so they are tested with made-up
 * numbers. Three kinds: a disk filling, a service that was running and has stopped, and the kernel stopping a program for lack
 * of memory. Each clears at a lower level than it starts at, so it doesn't flap, and none of them acts: they only tell.
 */

export const MINUTE = 60_000;
export const HOUR = 3_600_000;
/** A disk at or past this is an alert. */
export const DISK_ON = 90;
/** An alert for a disk clears below this. */
export const DISK_OFF = 85;
/** A disk on course to be full within this many hours (by its own trend) is an alert; it clears when the course is past the second. */
export const TREND_ON_HOURS = 72;
export const TREND_OFF_HOURS = 96;
/** The trend needs at least this much history (hours) and readings, and the disk must have risen at least this many points. */
export const TREND_MIN_SPAN_HOURS = 6;
export const TREND_MIN_READINGS = 90;
export const TREND_MIN_RISE = 1;
/** A trend alert is only for a disk already this full: a nearly empty disk filling by a point a day is not news. */
export const TREND_MIN_PERCENT = 50;
/** A service must read stopped this many readings in a row (and none unknown or running among them). */
export const STOPPED_READINGS = 3;
/** The memory alert stays this long after the last kill (or until Not now). */
export const OOM_KEEP_MS = 24 * HOUR;

export type AlertKind = 'disk' | 'service' | 'oom';
export interface Found { key: string; kind: AlertKind; level: 'error' | 'warn'; text: string; detail: string }

/** What is kept for one alert. `since` is when it began; `dismissed` is the person's Not now, which holds until it clears. */
export interface StoredAlert extends Found { since: number; updated: number; dismissed: boolean; count: number }

const keyOf = (kind: string, what: string): string => `server-health:${kind}:${what}`;
export const OOM_KEY = keyOf('oom', 'kernel');

/**
 * The disk's trend: the median of the slopes between every pair of hourly readings (the last reading of each hour) over the
 * window, so one big write doesn't make a steady disk look like a fast climb. Null with too little to go on.
 */
export function diskTrend(day: Sample[], path: string): { perHour: number; spanHours: number; rise: number } | null {
  const pts = day.filter((s) => typeof s.disks[path] === 'number').map((s) => ({ t: s.at, v: s.disks[path] }));
  if (pts.length < TREND_MIN_READINGS) return null;
  const spanHours = (pts[pts.length - 1].t - pts[0].t) / HOUR;
  if (spanHours < TREND_MIN_SPAN_HOURS) return null;
  const hourly = new Map<number, { t: number; v: number }>();
  for (const p of pts) hourly.set(Math.floor(p.t / HOUR), p); // the last reading of each hour wins
  const h = [...hourly.values()];
  if (h.length < TREND_MIN_SPAN_HOURS) return null;
  const slopes: number[] = [];
  for (let i = 0; i < h.length; i++) for (let j = i + 1; j < h.length; j++) slopes.push((h[j].v - h[i].v) / ((h[j].t - h[i].t) / HOUR));
  slopes.sort((x, y) => x - y);
  const mid = slopes.length >> 1;
  const perHour = slopes.length % 2 ? slopes[mid] : (slopes[mid - 1] + slopes[mid]) / 2;
  return { perHour, spanHours, rise: pts[pts.length - 1].v - pts[0].v };
}

const words = (hours: number): string => (hours < 48 ? `about ${Math.max(1, Math.round(hours))} hours` : `about ${Math.round(hours / 24)} days`);

/**
 * Disk alerts. `day` is the last 24 hours of readings, oldest first; `active` the keys that are alerts now (they use the lower
 * clear levels).
 */
export function diskAlerts(day: Sample[], active: ReadonlySet<string>): Found[] {
  const latest = day[day.length - 1];
  if (!latest) return [];
  const out: Found[] = [];
  for (const [path, pct] of Object.entries(latest.disks)) {
    // Two keys: a Not now on the amber trend warning must not hide the red alert that follows it.
    const fullKey = keyOf('disk-full', path);
    const trendKey = keyOf('disk-trend', path);
    if (pct >= DISK_ON || (active.has(fullKey) && pct >= DISK_OFF)) {
      out.push({ key: fullKey, kind: 'disk', level: 'error', text: `Disk ${path} is ${Math.round(pct)}% full`, detail: `The disk at ${path} is ${pct}% full. When a disk fills, programs on it (the database, the sites, CodeWorks itself) start failing. CodeWorks only tells you; it deletes nothing.` });
      continue;
    }
    const tr = diskTrend(day, path);
    if (!tr || tr.perHour <= 0 || pct < TREND_MIN_PERCENT || tr.rise < TREND_MIN_RISE) continue;
    const hoursLeft = (100 - pct) / tr.perHour;
    if (hoursLeft <= (active.has(trendKey) ? TREND_OFF_HOURS : TREND_ON_HOURS)) {
      out.push({ key: trendKey, kind: 'disk', level: 'warn', text: `Disk ${path} will be full in ${words(hoursLeft)}`, detail: `The disk at ${path} is ${pct}% full and has been filling by about ${Math.round(tr.perHour * 24 * 10) / 10} points a day over the last ${Math.round(tr.spanHours)} hours. At that rate it is full in ${words(hoursLeft)}. A trend is a straight line through the last day, not a promise.` });
    }
  }
  return out;
}

/**
 * Service alerts. `recent` is the newest readings (oldest first; fewer than STOPPED_READINGS says nothing), `seen` the
 * services ever read running. A service never seen running (not installed here) never alerts; one unknown (this server
 * doesn't report services) never alerts.
 */
export function serviceAlerts(recent: Sample[], seen: ReadonlySet<string>): Found[] {
  const last = recent.slice(-STOPPED_READINGS);
  if (last.length < STOPPED_READINGS) return [];
  const out: Found[] = [];
  for (const name of WATCHED_SERVICES) {
    if (!seen.has(name)) continue;
    if (!last.every((s) => s.services[name] === 'stopped')) continue;
    out.push({ key: keyOf('service', name), kind: 'service', level: 'error', text: `${name} has stopped`, detail: `${name} was running and has read as stopped for ${STOPPED_READINGS} readings in a row (about ${STOPPED_READINGS} minutes). CodeWorks does not restart it; if you stopped it on purpose, choose Not now.` });
  }
  return out;
}

/** Programs the kernel stopped for lack of memory between two readings (a fall, or a different boot, means the machine restarted: not a kill). */
export function newKills(prev: Sample | null, cur: Sample): number {
  if (!prev || prev.oom === null || cur.oom === null) return 0;
  if (prev.boot !== null && cur.boot !== null && prev.boot !== cur.boot) return 0; // a boot starts the count again: can't compare
  return cur.oom > prev.oom ? cur.oom - prev.oom : 0;
}

/**
 * Brings the stored alerts up to date. `found` are the disk and service alerts that hold now; `kills` the programs stopped for
 * memory since the last reading. Disk and service alerts that no longer hold are removed (and a Not now with them: a new
 * trouble is a new alert). The memory alert is kept for OOM_KEEP_MS after the last kill, gains the new kills, and a new kill
 * undoes a Not now.
 */
export function reconcile(existing: StoredAlert[], found: Found[], kills: number, now: number): StoredAlert[] {
  const byKey = new Map(existing.map((a) => [a.key, a]));
  const out: StoredAlert[] = [];
  for (const f of found) {
    const was = byKey.get(f.key);
    out.push({ ...f, since: was?.since ?? now, updated: now, dismissed: was?.dismissed ?? false, count: 0 });
  }
  const oom = byKey.get(OOM_KEY);
  const live = oom && now - oom.updated < OOM_KEEP_MS ? oom : undefined;
  if (kills > 0) {
    const count = (live?.count ?? 0) + kills;
    out.push({
      key: OOM_KEY, kind: 'oom', level: 'warn', since: live?.since ?? now, updated: now, dismissed: false, count,
      text: count === 1 ? 'A program was stopped for using too much memory' : `${count} programs were stopped for using too much memory`,
      detail: `Since this alert began the kernel has stopped ${count === 1 ? 'a program' : `${count} programs`} for using too much memory. That is either the server running out of memory, or a limit set on that program, such as the 1 GB cap on the checks CodeWorks runs; the count can't tell which, nor name the program. The kernel log names it (look for "Out of memory" or "Killed process"). CodeWorks only tells; it stops or restarts nothing.`,
    });
  } else if (live) out.push(live);
  return out;
}
