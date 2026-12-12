import type { Ctx } from '../../ctx.js';
import { addColumn, type DB } from '../../lib/db.js';
import type { FeatureStore } from '../types.js';
import type { StoredAlert } from './rules.js';
import type { Sample } from './sample.js';

/**
 * What the health history keeps: one small row a minute (numbers only: percents, service states, the kernel's kill
 * count), the services ever seen running, and the alerts that hold now. Nothing in it belongs to a project, and no text from
 * a log or a command is kept. Readings are kept KEEP_DAYS days and pruned hourly by the loader.
 */
export const SAMPLES = 'f_server_health__samples';
export const SEEN = 'f_server_health__seen';
export const ALERTS = 'f_server_health__alerts';
export const KEEP_DAYS = 30;
const DAY = 86_400_000;

export function migrate(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${SAMPLES} (
    at INTEGER PRIMARY KEY, cpu REAL, mem REAL NOT NULL, swap REAL NOT NULL, disks TEXT NOT NULL, services TEXT NOT NULL, oom INTEGER
  )`);
  addColumn(db, SAMPLES, 'boot', 'TEXT');
  db.exec(`CREATE TABLE IF NOT EXISTS ${SEEN} (name TEXT PRIMARY KEY, at INTEGER NOT NULL)`);
  db.exec(`CREATE TABLE IF NOT EXISTS ${ALERTS} (
    key TEXT PRIMARY KEY, kind TEXT NOT NULL, level TEXT NOT NULL, text TEXT NOT NULL, detail TEXT NOT NULL,
    since INTEGER NOT NULL, updated INTEGER NOT NULL, dismissed INTEGER NOT NULL DEFAULT 0, count INTEGER NOT NULL DEFAULT 0
  )`);
}

interface Row { at: number; cpu: number | null; mem: number; swap: number; disks: string; services: string; oom: number | null; boot: string | null }

const parseObj = (s: string): Record<string, never> => {
  try { const v = JSON.parse(s) as unknown; return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, never>) : {}; } catch { return {}; }
};
const toSample = (r: Row): Sample => ({ at: r.at, cpu: r.cpu, mem: r.mem, swap: r.swap, disks: parseObj(r.disks), services: parseObj(r.services), oom: r.oom, boot: r.boot ?? null });

export function addSample(ctx: Ctx, s: Sample): void {
  ctx.db.prepare(`INSERT OR REPLACE INTO ${SAMPLES} (at, cpu, mem, swap, disks, services, oom, boot) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(s.at, s.cpu, s.mem, s.swap, JSON.stringify(s.disks), JSON.stringify(s.services), s.oom, s.boot);
  const seen = ctx.db.prepare(`INSERT INTO ${SEEN} (name, at) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET at = excluded.at`);
  for (const [name, state] of Object.entries(s.services)) if (state === 'running') seen.run(name, s.at);
}

/** Readings from `since` on, oldest first (at most `limit`, the newest ones). */
export function samplesSince(ctx: Ctx, since: number, limit = 50_000): Sample[] {
  return (ctx.db.prepare(`SELECT * FROM (SELECT * FROM ${SAMPLES} WHERE at >= ? ORDER BY at DESC LIMIT ?) ORDER BY at`).all(since, limit) as Row[]).map(toSample);
}

export function lastSamples(ctx: Ctx, n: number): Sample[] {
  return (ctx.db.prepare(`SELECT * FROM (SELECT * FROM ${SAMPLES} ORDER BY at DESC LIMIT ?) ORDER BY at`).all(n) as Row[]).map(toSample);
}

export const seenRunning = (ctx: Ctx): Set<string> => new Set((ctx.db.prepare(`SELECT name FROM ${SEEN}`).all() as Array<{ name: string }>).map((r) => r.name));

interface AlertRow { key: string; kind: StoredAlert['kind']; level: StoredAlert['level']; text: string; detail: string; since: number; updated: number; dismissed: number; count: number }
export function storedAlerts(ctx: Ctx): StoredAlert[] {
  return (ctx.db.prepare(`SELECT * FROM ${ALERTS} ORDER BY since`).all() as AlertRow[]).map((r) => ({ ...r, dismissed: !!r.dismissed }));
}

/** Replaces the stored alerts with `next` in one step. */
export function saveAlerts(ctx: Ctx, next: StoredAlert[]): void {
  const ins = ctx.db.prepare(`INSERT INTO ${ALERTS} (key, kind, level, text, detail, since, updated, dismissed, count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  ctx.db.transaction(() => {
    ctx.db.prepare(`DELETE FROM ${ALERTS}`).run();
    for (const a of next) ins.run(a.key, a.kind, a.level, a.text, a.detail, a.since, a.updated, a.dismissed ? 1 : 0, a.count);
  })();
}

/** Not now: true when there was such an alert. */
export function dismissAlert(ctx: Ctx, key: string): boolean {
  return ctx.db.prepare(`UPDATE ${ALERTS} SET dismissed = 1 WHERE key = ?`).run(key).changes > 0;
}

export const stores: FeatureStore[] = [{
  name: 'Server health: a reading a minute (percents, service states, the kernel kill count), the services ever seen running, and the alerts now',
  where: 'db',
  perProject: false,
  whyNotPerProject: 'it describes this whole server (CPU, memory, disks, services); nothing in it names a project, folder or session',
  prune: (ctx, now) => ctx.db.prepare(`DELETE FROM ${SAMPLES} WHERE at < ?`).run(now - KEEP_DAYS * DAY).changes,
}];
