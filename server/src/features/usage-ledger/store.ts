import type { DB } from '../../lib/db.js';
import type { Delta } from './otlp.js';
import { MAX_NAMES_PER_DAY } from './otlp.js';

/**
 * The usage ledger's table: running totals per day, session, kind and name, in CodeWorks' own database. Only counts and short
 * plain names (otlp.ts); no prompt text and no money. Rows older than the keeping setting are removed by the hourly prune.
 */
export const TABLE = 'f_usage_ledger__daily';

export function migrate(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      day TEXT NOT NULL,
      session_id TEXT NOT NULL,
      project TEXT NOT NULL DEFAULT '',
      account TEXT NOT NULL DEFAULT '',
      metric TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      plugin TEXT NOT NULL DEFAULT '',
      value REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (day, session_id, metric, name, plugin)
    );
    CREATE INDEX IF NOT EXISTS ${TABLE}_project ON ${TABLE} (project, day);
  `);
}

export const dayOf = (ts: number): string => new Date(ts).toISOString().slice(0, 10);

/** A point's time is trusted only inside [two days ago, five minutes ahead] of the server's clock; outside it counts as now. */
export const PAST_MS = 2 * 86_400_000;
export const AHEAD_MS = 5 * 60_000;
/** The most rows one session may hold in all; past it, new keys fold into that day's "other" row, and are dropped if that is new too. */
export const MAX_ROWS_PER_SESSION = 5000;
export const clampTs = (ts: number, now: number): number => (Number.isFinite(ts) && ts >= now - PAST_MS && ts <= now + AHEAD_MS ? ts : now);

/**
 * Adds deltas to the totals. `project` and `account` are the session's, as CodeWorks knows them; `now` is the server's clock
 * (point times are clamped to it here too, whatever the parser did). Returns how many rows changed.
 */
export function record(db: DB, deltas: Delta[], project: string, account: string, now: number): number {
  if (!deltas.length) return 0;
  const up = db.prepare(`INSERT INTO ${TABLE} (day, session_id, project, account, metric, name, plugin, value) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (day, session_id, metric, name, plugin) DO UPDATE SET value = value + excluded.value, project = excluded.project, account = excluded.account`);
  const has = db.prepare(`SELECT 1 FROM ${TABLE} WHERE day = ? AND session_id = ? AND metric = ? AND name = ? AND plugin = ?`);
  // Distinct (name, plugin) pairs, not names alone: a plugin value of its own must not open a new row past the cap.
  const pairs = db.prepare(`SELECT COUNT(*) AS n FROM (SELECT DISTINCT name, plugin FROM ${TABLE} WHERE day = ? AND session_id = ?)`);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM ${TABLE} WHERE session_id = ?`);
  let n = 0;
  // Summed by key first: a big export is a few rows, not thousands of writes.
  const sum = new Map<string, Delta>();
  for (const raw of deltas) {
    const d = { ...raw, ts: clampTs(raw.ts, now) };
    const k = `${dayOf(d.ts)}\n${d.session}\n${d.metric}\n${d.name}\n${d.plugin}`;
    const have = sum.get(k);
    if (have) have.value += d.value; else sum.set(k, d);
  }
  db.transaction(() => {
    for (const d of sum.values()) {
      const day = dayOf(d.ts);
      let name = d.name;
      let plugin = d.plugin;
      // A session adds at most MAX_NAMES_PER_DAY distinct (name, plugin) pairs a day; later new ones are counted as "other".
      if (!(name === 'other' && plugin === '') && !has.get(day, d.session, d.metric, name, plugin) && (pairs.get(day, d.session) as { n: number }).n >= MAX_NAMES_PER_DAY) { name = 'other'; plugin = ''; }
      // And at most MAX_ROWS_PER_SESSION rows in all: a new key past it folds into "other", or is dropped when that row is new too.
      if (!has.get(day, d.session, d.metric, name, plugin) && (total.get(d.session) as { n: number }).n >= MAX_ROWS_PER_SESSION) {
        name = 'other'; plugin = '';
        if (!has.get(day, d.session, d.metric, name, plugin)) continue;
      }
      up.run(day, d.session, project, account, d.metric, name, plugin, d.value);
      n++;
    }
  })();
  return n;
}

export interface LedgerRow { day: string; session: string; project: string; account: string; metric: string; name: string; plugin: string; value: number }
const rows = (db: DB, sql: string, ...args: unknown[]): LedgerRow[] =>
  (db.prepare(sql).all(...args) as Array<Record<string, unknown>>).map((r) => ({ day: String(r.day), session: String(r.session_id), project: String(r.project), account: String(r.account), metric: String(r.metric), name: String(r.name), plugin: String(r.plugin), value: Number(r.value) }));

/** Every row from `sinceDay` (YYYY-MM-DD) on, at most `limit`. */
export const since = (db: DB, sinceDay: string, limit = 50_000): LedgerRow[] =>
  rows(db, `SELECT * FROM ${TABLE} WHERE day >= ? ORDER BY day, session_id LIMIT ?`, sinceDay, limit);

/**
 * The report's rows from `sinceDay` on: each session's key summed over the period's days in SQL (day is the first day it was
 * seen), so the whole period is counted however many day rows it holds; nothing is cut off.
 */
export const totalsSince = (db: DB, sinceDay: string): LedgerRow[] =>
  rows(db, `SELECT MIN(day) AS day, session_id, project, account, metric, name, plugin, SUM(value) AS value FROM ${TABLE} WHERE day >= ?
    GROUP BY session_id, project, account, metric, name, plugin ORDER BY 1, 2`, sinceDay);

export const forProject = (db: DB, project: string): LedgerRow[] => rows(db, `SELECT * FROM ${TABLE} WHERE project = ? ORDER BY day, session_id LIMIT 100000`, project);

export const firstDay = (db: DB): string | null => (db.prepare(`SELECT MIN(day) AS d FROM ${TABLE}`).get() as { d: string | null }).d;

/**
 * Removes rows older than `days` days (0 keeps every past day) and, always, rows of a day after tomorrow's. Returns how many went.
 * `removed(day)` is told when old days went: every day before `day` is gone (the report says so, so a long period never reads
 * as complete).
 */
export function prune(db: DB, now: number, days: number, removed?: (beforeDay: string) => void): number {
  let n = Number(db.prepare(`DELETE FROM ${TABLE} WHERE day > ?`).run(dayOf(now + 86_400_000)).changes);
  if (days) {
    const before = dayOf(now - days * 86_400_000);
    const old = Number(db.prepare(`DELETE FROM ${TABLE} WHERE day < ?`).run(before).changes);
    if (old) removed?.(before);
    n += old;
  }
  return n;
}

/** The kv key holding the day before which the keep setting removed days (null: nothing removed since the ledger began). */
export const REMOVED_KEY = 'usage-ledger:removedBefore';

export const eraseProject = (db: DB, project: string): number => Number(db.prepare(`DELETE FROM ${TABLE} WHERE project = ?`).run(project).changes);
export const eraseAll = (db: DB): number => Number(db.prepare(`DELETE FROM ${TABLE}`).run().changes);
