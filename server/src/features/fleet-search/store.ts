import type { DB, KV } from '../../lib/db.js';
import { retention } from '../../lib/retention.js';

/**
 * Fleet search's tables. Two tables, both in CodeWorks' own database, never in a project folder:
 *  - ROWS: one row per indexed step, keyed by the event's id in CodeWorks' event record: when, which session, its project
 *    and folder, the kind of step, the tool, and the step's one-line label, masked when it was indexed.
 *  - TEXT: a contentless FTS5 table (SQLite's built-in text search, trigram tokenizer: any piece of three or more characters,
 *    any case; content='' keeps only the search index, not a second copy of the text; contentless_delete=1 lets a row be
 *    deleted) whose rowid is the same event id. Its text is only the masked text built by build.ts, never the raw event.
 * The index is a copy of what the event record already holds, cut down and masked. It is capped (MAX_ROWS) and pruned with the
 * event record's keeping time; a row whose event has gone is never shown (query.ts checks the event is still there).
 */

export const ROWS = 'f_fleet_search__rows';
export const TEXT = 'f_fleet_search__text';
/** The most steps the index holds; past it, the oldest go. */
export const MAX_ROWS = 100_000;
/** How long an indexed step is kept: the event record's own keeping time (30 days unless the person changed it in Data and
 *  retention, lib/retention.ts), read each time. */
export const keepDays = (): number => retention().eventsDays;
/** The kv key holding the id of the last event the indexer has looked at (so a restart carries on, never starts again). */
export const DONE_KEY = 'feature:fleet-search:indexedTo';
/** The kv key holding the projects erased (Delete project): project → the last event id there was then, and when. */
export const ERASED_KEY = 'feature:fleet-search:erased';

export type StepKind = 'command' | 'file' | 'search' | 'web' | 'other';
export const STEP_KINDS: readonly StepKind[] = [
  'command',
  'file',
  'search',
  'web',
  'other',
];

export interface IndexRow {
  eventId: number;
  ts: number;
  session: string;
  project: string;
  folder: string;
  kind: StepKind;
  tool: string;
  label: string;
  failed: boolean;
}

export function migrate(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${ROWS} (
      event_id INTEGER PRIMARY KEY,
      ts INTEGER NOT NULL,
      session_id TEXT NOT NULL,
      project TEXT NOT NULL,
      folder TEXT NOT NULL,
      kind TEXT NOT NULL,
      tool TEXT NOT NULL,
      label TEXT NOT NULL,
      failed INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS ${ROWS}_ts ON ${ROWS}(ts);
    CREATE INDEX IF NOT EXISTS ${ROWS}_project ON ${ROWS}(project, ts);
  `);
  try {
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS ${TEXT} USING fts5(body, content = '', contentless_delete = 1, tokenize = 'trigram')`);
  } catch (e) {
    throw new Error(`This server's SQLite has no full-text search with the trigram tokenizer (FTS5), which Fleet search needs: ${(e as Error).message}`, { cause: e });
  }
}

/** Add one step (both tables, one transaction). An event already indexed is left as it is. */
export function addRows(db: DB, rows: Array<IndexRow & { body: string }>): number {
  if (!rows.length) return 0;
  const has = db.prepare(`SELECT 1 FROM ${ROWS} WHERE event_id = ?`);
  const ins = db.prepare(`INSERT INTO ${ROWS} (event_id, ts, session_id, project, folder, kind, tool, label, failed) VALUES (?,?,?,?,?,?,?,?,?)`);
  const txt = db.prepare(`INSERT INTO ${TEXT} (rowid, body) VALUES (?, ?)`);
  let n = 0;
  db.transaction(() => {
    for (const r of rows) {
      if (has.get(r.eventId)) continue;
      ins.run(r.eventId, r.ts, r.session, r.project, r.folder, r.kind, r.tool, r.label, r.failed ? 1 : 0);
      txt.run(r.eventId, r.body);
      n++;
    }
  })();
  return n;
}

/** Remove the steps a WHERE clause on ROWS picks, from both tables, in one transaction. */
function removeWhere(db: DB, where: string, args: unknown[]): number {
  let n = 0;
  db.transaction(() => {
    db.prepare(`DELETE FROM ${TEXT} WHERE rowid IN (SELECT event_id FROM ${ROWS} WHERE ${where})`).run(...args);
    n = db.prepare(`DELETE FROM ${ROWS} WHERE ${where}`).run(...args).changes;
  })();
  return n;
}

/**
 * The prune (called by the features' hourly prune only): steps past the keeping time, steps
 * whose event is older than the oldest event still in the record (the record's own prune took it), and the oldest past MAX_ROWS.
 */
export function pruneIndex(db: DB, now = Date.now(), days = keepDays(), maxRows = MAX_ROWS): number {
  let n = removeWhere(db, 'ts < ?', [now - days * 86_400_000]);
  const oldest = (db.prepare('SELECT MIN(id) AS id FROM events').get() as { id: number | null }).id;
  n += oldest === null ? removeWhere(db, '1 = 1', []) : removeWhere(db, 'event_id < ?', [oldest]);
  const count = (db.prepare(`SELECT COUNT(*) AS n FROM ${ROWS}`).get() as { n: number }).n;
  if (count > maxRows) {
    const cut = db.prepare(`SELECT event_id FROM ${ROWS} ORDER BY event_id DESC LIMIT 1 OFFSET ?`).get(maxRows - 1) as { event_id: number } | undefined;
    if (cut) n += removeWhere(db, 'event_id < ?', [cut.event_id]);
  }
  return n;
}

export type Erased = Record<string, { to: number; at: number }>;
const erasedOf = (kv: KV): Erased => {
  const v = kv.get<unknown>(ERASED_KEY, {});
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Erased) : {};
};
/** The erased projects, as the indexer checks them. */
export const erasedProjects = (kv: KV): Erased => erasedOf(kv);

/**
 * Forget one project's steps (Delete project), and remember that it was erased up to the newest event there was then,
 * so a backfill still running can't index those events again. Remembered for the keeping time (pruneErased).
 */
export function eraseProjectRows(db: DB, project: string, kv?: KV, now = Date.now()): number {
  if (kv) {
    const to = (db.prepare('SELECT MAX(id) AS id FROM events').get() as { id: number | null }).id ?? 0;
    kv.set(ERASED_KEY, { ...erasedOf(kv), [project]: { to, at: now } });
  }
  return removeWhere(db, "project = ? OR folder = ? OR folder LIKE ? ESCAPE '\\'", [project, project, `${project.replace(/[\\%_]/g, '\\$&')}/%`]);
}

/** Erased projects are remembered no longer than the keeping time: their events are gone from the record by then. */
export function pruneErased(kv: KV, now = Date.now(), days = keepDays()): void {
  const e = erasedOf(kv);
  const kept = Object.fromEntries(Object.entries(e).filter(([, v]) => v && typeof v.at === 'number' && v.at >= now - days * 86_400_000));
  if (Object.keys(kept).length !== Object.keys(e).length) kv.set(ERASED_KEY, kept);
}

export function rowCount(db: DB): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${ROWS}`).get() as { n: number }).n;
}
