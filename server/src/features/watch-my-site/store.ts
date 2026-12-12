import crypto from 'node:crypto';
import type { Ctx } from '../../ctx.js';
import { addColumn, type DB } from '../../lib/db.js';
import type { FeatureStore } from '../types.js';
import { MAX_JOBS, MAX_SITES, type SiteRun, type SiteState } from './rules.js';

/**
 * What Watch my site keeps: the addresses the owner added, the jobs with a heartbeat (only a hash of each token, shown
 * once), and a short log of ups, downs and late jobs. Nothing here belongs to a project. The log is kept 30 days and at most
 * LOG_MAX rows.
 */
export const SITES = 'f_watch_my_site__sites';
export const JOBS = 'f_watch_my_site__jobs';
export const LOG = 'f_watch_my_site__log';
export const STATE = 'f_watch_my_site__state';
export const LOG_MAX = 500;
export const KEEP_DAYS = 30;
const DAY = 86_400_000;

export function migrate(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${SITES} (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, every_min INTEGER NOT NULL, created INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'unknown', fails INTEGER NOT NULL DEFAULT 0, since INTEGER NOT NULL DEFAULT 0,
    last_check INTEGER, last_status INTEGER, last_ms INTEGER, last_error TEXT, dismissed INTEGER NOT NULL DEFAULT 0
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS ${JOBS} (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, period_min INTEGER NOT NULL, grace_min INTEGER NOT NULL, token_hash TEXT NOT NULL UNIQUE,
    created INTEGER NOT NULL, last_beat INTEGER, late INTEGER NOT NULL DEFAULT 0, late_since INTEGER, dismissed INTEGER NOT NULL DEFAULT 0
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS ${LOG} (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, what TEXT NOT NULL, text TEXT NOT NULL)`);
  db.exec(`CREATE INDEX IF NOT EXISTS ${LOG}_at ON ${LOG} (at)`);
  db.exec(`CREATE TABLE IF NOT EXISTS ${STATE} (k TEXT PRIMARY KEY, v INTEGER NOT NULL)`);
  // The start of a fresh window a restart gave a job, kept so a later restart doesn't take it back (a heartbeat clears it).
  addColumn(db, JOBS, 'window_from', 'INTEGER');
}

export interface Site { id: string; name: string; url: string; everyMin: number; created: number; state: SiteState; fails: number; since: number; lastCheck: number | null; lastStatus: number | null; lastMs: number | null; lastError: string | null; dismissed: boolean }
export interface Job { id: string; name: string; periodMin: number; graceMin: number; created: number; lastBeat: number | null; late: boolean; lateSince: number | null; dismissed: boolean; windowFrom: number | null }

interface SiteRow { id: string; name: string; url: string; every_min: number; created: number; state: SiteState; fails: number; since: number; last_check: number | null; last_status: number | null; last_ms: number | null; last_error: string | null; dismissed: number }
interface JobRow { id: string; name: string; period_min: number; grace_min: number; created: number; last_beat: number | null; late: number; late_since: number | null; dismissed: number; window_from: number | null }
const toSite = (r: SiteRow): Site => ({ id: r.id, name: r.name, url: r.url, everyMin: r.every_min, created: r.created, state: r.state, fails: r.fails, since: r.since, lastCheck: r.last_check, lastStatus: r.last_status, lastMs: r.last_ms, lastError: r.last_error, dismissed: !!r.dismissed });
const toJob = (r: JobRow): Job => ({ id: r.id, name: r.name, periodMin: r.period_min, graceMin: r.grace_min, created: r.created, lastBeat: r.last_beat, late: !!r.late, lateSince: r.late_since, dismissed: !!r.dismissed, windowFrom: r.window_from });

export const sites = (ctx: Ctx): Site[] => (ctx.db.prepare(`SELECT id, name, url, every_min, created, state, fails, since, last_check, last_status, last_ms, last_error, dismissed FROM ${SITES} ORDER BY created`).all() as SiteRow[]).map(toSite);
export const jobs = (ctx: Ctx): Job[] => (ctx.db.prepare(`SELECT id, name, period_min, grace_min, created, last_beat, late, late_since, dismissed, window_from FROM ${JOBS} ORDER BY created`).all() as JobRow[]).map(toJob);

export function addSite(ctx: Ctx, s: { name: string; url: string; everyMin: number }, now: number): Site | string {
  const n = (ctx.db.prepare(`SELECT count(*) AS n FROM ${SITES}`).get() as { n: number }).n;
  if (n >= MAX_SITES) return `At most ${MAX_SITES} sites can be watched. Remove one first.`;
  if ((ctx.db.prepare(`SELECT 1 FROM ${SITES} WHERE url = ?`).get(s.url))) return 'That address is already on the list.';
  const id = crypto.randomBytes(6).toString('hex');
  ctx.db.prepare(`INSERT INTO ${SITES} (id, name, url, every_min, created, since) VALUES (?, ?, ?, ?, ?, ?)`).run(id, s.name, s.url, s.everyMin, now, now);
  return sites(ctx).find((x) => x.id === id)!;
}
export const removeSite = (ctx: Ctx, id: string): boolean => ctx.db.prepare(`DELETE FROM ${SITES} WHERE id = ?`).run(id).changes > 0;

export function saveCheck(ctx: Ctx, id: string, run: SiteRun, r: { status: number | null; ms: number; error?: string }, now: number): void {
  // A site that is up again, or not down any more, forgets its Not now: the next trouble is a new alert.
  ctx.db.prepare(`UPDATE ${SITES} SET state = ?, fails = ?, since = ?, last_check = ?, last_status = ?, last_ms = ?, last_error = ?, dismissed = CASE WHEN ? = 'down' THEN dismissed ELSE 0 END WHERE id = ?`)
    .run(run.state, run.fails, run.since, now, r.status, r.ms, r.error ?? null, run.state, id);
}

export const hashToken = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');

/** Makes a job; the token is returned here and nowhere else (only its hash is kept). */
export function addJob(ctx: Ctx, j: { name: string; periodMin: number; graceMin: number }, now: number): { job: Job; token: string } | string {
  const n = (ctx.db.prepare(`SELECT count(*) AS n FROM ${JOBS}`).get() as { n: number }).n;
  if (n >= MAX_JOBS) return `At most ${MAX_JOBS} jobs can have a heartbeat. Remove one first.`;
  const id = crypto.randomBytes(6).toString('hex');
  const token = crypto.randomBytes(32).toString('base64url');
  ctx.db.prepare(`INSERT INTO ${JOBS} (id, name, period_min, grace_min, token_hash, created) VALUES (?, ?, ?, ?, ?, ?)`).run(id, j.name, j.periodMin, j.graceMin, hashToken(token), now);
  return { job: jobs(ctx).find((x) => x.id === id)!, token };
}
export const removeJob = (ctx: Ctx, id: string): boolean => ctx.db.prepare(`DELETE FROM ${JOBS} WHERE id = ?`).run(id).changes > 0;

/** A heartbeat: the job it belongs to, or null for a token nobody has. Clears a late mark. */
export function recordBeat(ctx: Ctx, token: string, now: number): Job | null {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const row = ctx.db.prepare(`SELECT id FROM ${JOBS} WHERE token_hash = ?`).get(hashToken(token)) as { id: string } | undefined;
  if (!row) return null;
  ctx.db.prepare(`UPDATE ${JOBS} SET last_beat = ?, late = 0, late_since = NULL, dismissed = 0, window_from = NULL WHERE id = ?`).run(now, row.id);
  return jobs(ctx).find((x) => x.id === row.id) ?? null;
}

/** Marks a job late. Only a heartbeat (recordBeat) clears it: never a restart. */
export function setLate(ctx: Ctx, id: string, now: number): void {
  ctx.db.prepare(`UPDATE ${JOBS} SET late = 1, late_since = COALESCE(late_since, ?) WHERE id = ?`).run(now, id);
}

/** Keeps the fresh window a restart gave a job (only ever moves it later). */
export function setWindowFrom(ctx: Ctx, id: string, at: number): void {
  ctx.db.prepare(`UPDATE ${JOBS} SET window_from = ? WHERE id = ? AND (window_from IS NULL OR window_from < ?)`).run(at, id, at);
}

/** The last time a pass ran (null before the first): the start of the gap a restart leaves. */
export const lastAlive = (ctx: Ctx): number | null => (ctx.db.prepare(`SELECT v FROM ${STATE} WHERE k = 'alive'`).get() as { v: number } | undefined)?.v ?? null;
export const setAlive = (ctx: Ctx, now: number): void => { ctx.db.prepare(`INSERT INTO ${STATE} (k, v) VALUES ('alive', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`).run(now); };

/** Not now: only for an alert that is showing (a site that is down, a job that is late). */
export function dismiss(ctx: Ctx, key: string): boolean {
  const m = /^watch-my-site:(site|job):([0-9a-f]{12})$/.exec(key);
  if (!m) return false;
  return ctx.db.prepare(m[1] === 'site' ? `UPDATE ${SITES} SET dismissed = 1 WHERE id = ? AND state = 'down'` : `UPDATE ${JOBS} SET dismissed = 1 WHERE id = ? AND late = 1`).run(m[2]).changes > 0;
}

export function log(ctx: Ctx, what: string, text: string, now: number): void {
  ctx.db.prepare(`INSERT INTO ${LOG} (at, what, text) VALUES (?, ?, ?)`).run(now, what, text.slice(0, 300));
  ctx.db.prepare(`DELETE FROM ${LOG} WHERE id <= (SELECT id FROM ${LOG} ORDER BY id DESC LIMIT 1 OFFSET ?)`).run(LOG_MAX);
}
export const logRows = (ctx: Ctx, n = 50): Array<{ at: number; what: string; text: string }> =>
  ctx.db.prepare(`SELECT at, what, text FROM ${LOG} ORDER BY id DESC LIMIT ?`).all(n) as Array<{ at: number; what: string; text: string }>;

export const stores: FeatureStore[] = [{
  name: 'Watch my site: the addresses added, the jobs with a heartbeat (token hashes only) and a short log of ups and downs',
  where: 'db',
  perProject: false,
  whyNotPerProject: 'it describes web addresses and scheduled jobs of this whole server; nothing in it names a project, folder or session',
  prune: (ctx, now) => ctx.db.prepare(`DELETE FROM ${LOG} WHERE at < ?`).run(now - KEEP_DAYS * DAY).changes,
}];
