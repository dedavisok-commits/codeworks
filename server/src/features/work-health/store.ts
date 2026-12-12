import type { Ctx } from '../../ctx.js';
import type { DB } from '../../lib/db.js';
import type { FeatureStore } from '../types.js';
import { KEEP_WEEKS, SAMPLE_KINDS, addWeeks, weekStart, type Sample, type SampleKind } from './calc.js';

/**
 * What Work health keeps: small samples in one table, per project: a kind, a time, a number and the id of the event it
 * came from (so filling again from the stored events never counts one twice). Counts and times only: never a prompt, a command,
 * a file or a commit message. Kept KEEP_WEEKS weeks.
 */

export const TABLE = 'f_work_health__samples';

export function migrate(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    project TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL, at INTEGER NOT NULL, value REAL NOT NULL,
    PRIMARY KEY (project, kind, ref)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS ${TABLE}_at ON ${TABLE} (project, at)`);
}

export function addSamples(ctx: Ctx, rows: Array<{ project: string; sample: Sample }>): number {
  if (!rows.length) return 0;
  const ins = ctx.db.prepare(`INSERT OR IGNORE INTO ${TABLE} (project, kind, ref, at, value) VALUES (?, ?, ?, ?, ?)`);
  let n = 0;
  ctx.db.transaction(() => { for (const r of rows) n += ins.run(r.project, r.sample.kind, r.sample.ref, r.sample.at, r.sample.value).changes; })();
  return n;
}

export function samplesOf(ctx: Ctx, project: string, since: number): Sample[] {
  return (ctx.db.prepare(`SELECT kind, at, value, ref FROM ${TABLE} WHERE project = ? AND at >= ? ORDER BY at`).all(project, since) as Sample[])
    .filter((s) => (SAMPLE_KINDS as readonly string[]).includes(s.kind));
}

/** Samples of one kind in one week, oldest first (for the list of what was counted). */
export function samplesIn(ctx: Ctx, project: string, kinds: SampleKind[], from: number, to: number): Sample[] {
  const q = kinds.map(() => '?').join(',');
  return ctx.db.prepare(`SELECT kind, at, value, ref FROM ${TABLE} WHERE project = ? AND kind IN (${q}) AND at >= ? AND at < ? ORDER BY at`).all(project, ...kinds, from, to) as Sample[];
}

export const keepFrom = (now: number): number => addWeeks(weekStart(now), -(KEEP_WEEKS - 1));

export const stores: FeatureStore[] = [{
  name: 'Work health: where the stored events were read up to (one number, work-health:cursor)',
  where: 'kv',
  perProject: false,
  whyNotPerProject: 'one position in the event stream for the whole CodeWorks; it holds no project data',
}, {
  name: 'Work health: small samples (times and counts) per project, no text',
  where: 'db',
  perProject: true,
  prune: (ctx, now) => ctx.db.prepare(`DELETE FROM ${TABLE} WHERE at < ?`).run(keepFrom(now)).changes,
  eraseProject: (ctx, project) => { ctx.db.prepare(`DELETE FROM ${TABLE} WHERE project = ?`).run(project); },
  exportProject: (ctx, project) => {
    const rows = samplesOf(ctx, project, 0);
    return rows.length ? [{ path: 'work-health.json', data: JSON.stringify(rows.map(({ kind, at, value }) => ({ kind, at, value })), null, 1) }] : [];
  },
}];
