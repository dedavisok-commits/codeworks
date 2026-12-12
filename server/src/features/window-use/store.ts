import type { DB } from '../../lib/db.js';

/**
 * Window use: how often each KIND of window is opened or brought to the front, counted on this server only. One row
 * per window kind: how many times it was added by hand, as part of a ready-made group, by a link or a file asking for it, and
 * brought to the front; and the first and last time. Nothing else is kept: no project, session, folder, text or user. The
 * counts are never sent anywhere (docs/pending/p2-keys-search.md, "Window use").
 */
export const COUNTS = 'f_window_use__counts';

/** How a window came to be counted: added from a menu or by a command (hand), as a tab of a ready-made group (group), because a link or a file asked for it (link), or brought to the front (front). */
export const HOWS = ['hand', 'group', 'link', 'front'] as const;
export type How = (typeof HOWS)[number];

/** A window kind's name as the page writes it: lower-case letters and digits, short. Checked by length first, so a long value never reaches the pattern. */
export const KIND_MAX = 24;
const KIND_RE = /^[a-z][a-z0-9]*$/;
export const isKind = (k: unknown): k is string => typeof k === 'string' && k.length >= 2 && k.length <= KIND_MAX && KIND_RE.test(k);
export const isHow = (h: unknown): h is How => typeof h === 'string' && (HOWS as readonly string[]).includes(h);

/** The most distinct kinds kept, so a wrong caller can't grow the table without limit. A kind past it is not counted. */
export const MAX_KINDS = 64;

export interface KindUse { kind: string; hand: number; group: number; link: number; front: number; first: number; last: number }

export function migrate(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${COUNTS} (
      kind TEXT PRIMARY KEY,
      hand INTEGER NOT NULL DEFAULT 0,
      grp INTEGER NOT NULL DEFAULT 0,
      link INTEGER NOT NULL DEFAULT 0,
      front INTEGER NOT NULL DEFAULT 0,
      first_at INTEGER NOT NULL,
      last_at INTEGER NOT NULL
    );
  `);
}

const COLUMN: Record<How, string> = { hand: 'hand', group: 'grp', link: 'link', front: 'front' };

/** Count one use. False when the kind is new and the table already holds MAX_KINDS kinds. */
export function count(db: DB, kind: string, how: How, now: number): boolean {
  const col = COLUMN[how];
  const run = db.transaction((): boolean => {
    const have = db.prepare(`SELECT 1 FROM ${COUNTS} WHERE kind = ?`).get(kind);
    if (!have) {
      const n = (db.prepare(`SELECT COUNT(*) AS n FROM ${COUNTS}`).get() as { n: number }).n;
      if (n >= MAX_KINDS) return false;
      db.prepare(`INSERT INTO ${COUNTS} (kind, ${col}, first_at, last_at) VALUES (?, 1, ?, ?)`).run(kind, now, now);
      return true;
    }
    db.prepare(`UPDATE ${COUNTS} SET ${col} = ${col} + 1, last_at = ? WHERE kind = ?`).run(now, kind);
    return true;
  });
  return run();
}

export function all(db: DB): KindUse[] {
  const rows = db.prepare(`SELECT kind, hand, grp, link, front, first_at, last_at FROM ${COUNTS} ORDER BY kind`).all() as Array<{ kind: string; hand: number; grp: number; link: number; front: number; first_at: number; last_at: number }>;
  return rows.map((r) => ({ kind: r.kind, hand: r.hand, group: r.grp, link: r.link, front: r.front, first: r.first_at, last: r.last_at }));
}

/** Forget everything. Returns how many kinds were counted. */
export function reset(db: DB): number {
  return db.prepare(`DELETE FROM ${COUNTS}`).run().changes;
}
