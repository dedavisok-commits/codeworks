import type { Ctx } from '../../ctx.js';
import { HOUR, MINUTE } from './rules.js';
import { SAMPLES } from './store.js';

/** The ranges the History card offers: how far back, and the width of one point (readings in it are averaged). */
export const RANGES = {
  day: { span: 24 * HOUR, step: 5 * MINUTE },
  week: { span: 7 * 24 * HOUR, step: 30 * MINUTE },
  month: { span: 30 * 24 * HOUR, step: 2 * HOUR },
} as const;
export type RangeName = keyof typeof RANGES;
export const isRange = (v: unknown): v is RangeName => typeof v === 'string' && Object.hasOwn(RANGES, v);

export interface Point { cpu: number | null; mem: number; swap: number; disks: Record<string, number> }
export interface History {
  range: RangeName;
  from: number;
  to: number;
  step: number;
  /** One entry per step from `from`; null where no reading was taken (the server or CodeWorks was off): drawn as a gap. */
  points: Array<Point | null>;
  /** Programs the kernel stopped for lack of memory in the range, or null when this server's kernel doesn't say. */
  kernelKills: number | null;
  readings: number;
}

const r1 = (v: number): number => Math.round(v * 10) / 10;

interface Cached { until: number; value: History }
const cache = new WeakMap<object, Map<RangeName, Cached>>();
/** A month is a lot of rows to average, so an answer is kept this long (the browser asks once a minute). */
export const CACHE_MS = 30_000;

/**
 * The range as points ending at `now`. The readings are averaged inside the database (a month is 43,000 rows: parsing them in
 * JavaScript stalled the server), so only one row per point comes out. The kernel's kills are the rises between neighbouring
 * readings of the same boot; a fall, or a different boot, is a restart and not a kill, and a count that is never there reads
 * as null ("can't tell"), never 0.
 */
export function historyOf(ctx: Ctx, range: RangeName, now: number = Date.now()): History {
  const hit = cache.get(ctx)?.get(range);
  if (hit && hit.until > now) return hit.value;
  const { span, step } = RANGES[range];
  const from = Math.floor((now - span) / step) * step;
  const n = Math.ceil((now - from) / step) + 1;
  const points: Array<Point | null> = Array.from({ length: n }, () => null);
  const db = ctx.db;
  const base = db.prepare(`SELECT b, AVG(cpu) AS cpu, AVG(mem) AS mem, AVG(swap) AS swap FROM (SELECT CAST((at - ?) / ? AS INTEGER) AS b, cpu, mem, swap FROM ${SAMPLES} WHERE at >= ?) GROUP BY b`).all(from, step, from) as Array<{ b: number; cpu: number | null; mem: number; swap: number }>;
  for (const r of base) if (r.b >= 0 && r.b < n) points[r.b] = { cpu: r.cpu === null ? null : r1(r.cpu), mem: r1(r.mem), swap: r1(r.swap), disks: {} };
  const disks = db.prepare(`SELECT CAST((s.at - ?) / ? AS INTEGER) AS b, j.key AS path, AVG(j.value) AS v FROM ${SAMPLES} s, json_each(s.disks) j WHERE s.at >= ? AND json_valid(s.disks) AND typeof(j.value) IN ('integer', 'real') GROUP BY b, j.key`).all(from, step, from) as Array<{ b: number; path: string; v: number }>;
  for (const r of disks) { const p = points[r.b]; if (p) p.disks[r.path] = r1(r.v); }
  const k = db.prepare(`SELECT COALESCE(SUM(CASE WHEN oom > prev AND (boot IS NULL OR pboot IS NULL OR boot = pboot) THEN oom - prev ELSE 0 END), 0) AS kills, MAX(oom IS NOT NULL) AS known, COUNT(*) AS readings
    FROM (SELECT oom, boot, LAG(oom) OVER w AS prev, LAG(boot) OVER w AS pboot FROM ${SAMPLES} WHERE at >= ? WINDOW w AS (ORDER BY at))`).get(from) as { kills: number; known: number | null; readings: number };
  const value: History = { range, from, to: now, step, points, kernelKills: k.known ? k.kills : null, readings: k.readings };
  let m = cache.get(ctx);
  if (!m) { m = new Map(); cache.set(ctx, m); }
  m.set(range, { until: now + CACHE_MS, value });
  return value;
}
