import type { DB } from '../../lib/db.js';

/**
 * Gemini tools: the daily count per project, so a stuck session can't use up the owner's Google allowance. A call is
 * counted just before CodeWorks first starts agy for it (a refused call or a failed download is not counted, and its one
 * retry is not counted again); the day is this server's local day.
 */

export const USE_TABLE = 'f_gemini_tools__use';
export type Kind = 'image' | 'video';
/** The daily caps: 50 pictures and 20 videos a day per project. */
export const DAILY_CAP: Readonly<Record<Kind, number>> = { image: 50, video: 20 };
/** Days kept, for the prune. */
const KEEP_DAYS = 31;

export function migrate(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${USE_TABLE} (project TEXT NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (project, day, kind))`);
}

/** This server's local day, YYYY-MM-DD. */
export function dayOf(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function usedToday(db: DB, project: string, kind: Kind, now = Date.now()): number {
  const r = db.prepare(`SELECT n FROM ${USE_TABLE} WHERE project = ? AND day = ? AND kind = ?`).get(project, dayOf(now), kind) as { n: number } | undefined;
  return r?.n ?? 0;
}

/** Counts one call; returns the count after it. */
export function countOne(db: DB, project: string, kind: Kind, now = Date.now()): number {
  db.prepare(`INSERT INTO ${USE_TABLE} (project, day, kind, n) VALUES (?, ?, ?, 1) ON CONFLICT(project, day, kind) DO UPDATE SET n = n + 1`).run(project, dayOf(now), kind);
  return usedToday(db, project, kind, now);
}

export function pruneUse(db: DB, now: number): number {
  return db.prepare(`DELETE FROM ${USE_TABLE} WHERE day < ?`).run(dayOf(now - KEEP_DAYS * 86_400_000)).changes;
}

export function eraseUse(db: DB, project: string): void {
  db.prepare(`DELETE FROM ${USE_TABLE} WHERE project = ?`).run(project);
}

export function useRows(db: DB, project: string): Array<{ day: string; kind: string; n: number }> {
  return db.prepare(`SELECT day, kind, n FROM ${USE_TABLE} WHERE project = ? ORDER BY day, kind`).all(project) as Array<{ day: string; kind: string; n: number }>;
}
