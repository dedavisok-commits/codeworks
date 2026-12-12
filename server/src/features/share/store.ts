import type { Ctx } from '../../ctx.js';
import type { DB } from '../../lib/db.js';
import type { FeatureStore } from '../types.js';
import { KEEP_DAYS } from './rules.js';

/**
 * What Share keeps: one row per link, by project. A live link's address is kept only while it is live; an ended row keeps
 * who it was for, which port, when and why it ended, for KEEP_DAYS days. The tunnel itself is never kept: a CodeWorks restart
 * ends every link, and the service marks the rows left open as ended when it starts.
 */
export const LINKS = 'f_share__links';
const DAY = 86_400_000;

export type ShareState = 'starting' | 'checking' | 'live' | 'ended';
export interface ShareRow {
  id: string; project: string; port: number; what: string; email: string; minutes: number;
  created: number; endsAt: number; state: ShareState; url: string; endedAt: number | null; endReason: string | null; note: string;
}
interface Raw { id: string; project: string; port: number; what: string; email: string; minutes: number; created: number; ends_at: number; state: ShareState; url: string; ended_at: number | null; end_reason: string | null; note: string }
const toRow = (r: Raw): ShareRow => ({ id: r.id, project: r.project, port: r.port, what: r.what, email: r.email, minutes: r.minutes, created: r.created, endsAt: r.ends_at, state: r.state, url: r.url, endedAt: r.ended_at, endReason: r.end_reason, note: r.note });

export function migrate(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${LINKS} (
    id TEXT PRIMARY KEY, project TEXT NOT NULL, port INTEGER NOT NULL, what TEXT NOT NULL, email TEXT NOT NULL, minutes INTEGER NOT NULL,
    created INTEGER NOT NULL, ends_at INTEGER NOT NULL, state TEXT NOT NULL, url TEXT NOT NULL DEFAULT '',
    ended_at INTEGER, end_reason TEXT, note TEXT NOT NULL DEFAULT ''
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS ${LINKS}_project ON ${LINKS} (project)`);
}

export function insert(ctx: Ctx, r: ShareRow): void {
  ctx.db.prepare(`INSERT INTO ${LINKS} (id, project, port, what, email, minutes, created, ends_at, state, url, ended_at, end_reason, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(r.id, r.project, r.port, r.what, r.email, r.minutes, r.created, r.endsAt, r.state, r.url, r.endedAt, r.endReason, r.note);
}
export function setState(ctx: Ctx, id: string, state: ShareState, url?: string, endsAt?: number): void {
  ctx.db.prepare(`UPDATE ${LINKS} SET state = ?, url = COALESCE(?, url), ends_at = COALESCE(?, ends_at) WHERE id = ? AND state != 'ended'`).run(state, url ?? null, endsAt ?? null, id);
}
export const setWhat = (ctx: Ctx, id: string, what: string): void => { ctx.db.prepare(`UPDATE ${LINKS} SET what = ? WHERE id = ?`).run(what, id); };
/** Takes back a reservation that never became a link. */
export const remove = (ctx: Ctx, id: string): void => { ctx.db.prepare(`DELETE FROM ${LINKS} WHERE id = ?`).run(id); };
/** Ends a row (once): its address is dropped, the reason kept. */
export function end(ctx: Ctx, id: string, reason: string, note: string, now: number): boolean {
  return ctx.db.prepare(`UPDATE ${LINKS} SET state = 'ended', url = '', ended_at = ?, end_reason = ?, note = ? WHERE id = ? AND state != 'ended'`).run(now, reason, note.slice(0, 300), id).changes > 0;
}
export const get = (ctx: Ctx, id: string): ShareRow | null => { const r = ctx.db.prepare(`SELECT * FROM ${LINKS} WHERE id = ?`).get(id) as Raw | undefined; return r ? toRow(r) : null; };
export const open = (ctx: Ctx): ShareRow[] => (ctx.db.prepare(`SELECT * FROM ${LINKS} WHERE state != 'ended' ORDER BY created`).all() as Raw[]).map(toRow);
export const ofProject = (ctx: Ctx, project: string, n = 10): ShareRow[] =>
  (ctx.db.prepare(`SELECT * FROM ${LINKS} WHERE project = ? ORDER BY (state = 'ended'), created DESC LIMIT ?`).all(project, n) as Raw[]).map(toRow);

/** At start: every row left open belongs to a tunnel that died with the last CodeWorks. */
export function endLeftOpen(ctx: Ctx, now: number): number {
  return ctx.db.prepare(`UPDATE ${LINKS} SET state = 'ended', url = '', ended_at = ?, end_reason = 'restart' WHERE state != 'ended'`).run(now).changes;
}

export const stores: FeatureStore[] = [{
  name: 'Share: the links made for each project (who each was for, its port and how it ended; the address only while live)',
  where: 'db',
  perProject: true,
  prune: (ctx, now) => ctx.db.prepare(`DELETE FROM ${LINKS} WHERE state = 'ended' AND ended_at < ?`).run(now - KEEP_DAYS * DAY).changes,
  eraseProject: (ctx, projectPath) => { ctx.db.prepare(`DELETE FROM ${LINKS} WHERE project = ?`).run(projectPath); },
  exportProject: (ctx, projectPath) => {
    const rows = (ctx.db.prepare(`SELECT * FROM ${LINKS} WHERE project = ? ORDER BY created`).all(projectPath) as Raw[]).map(toRow)
      .map(({ url: _u, ...r }) => r);
    return rows.length ? [{ path: 'links.json', data: JSON.stringify(rows, null, 2) }] : [];
  },
}];
