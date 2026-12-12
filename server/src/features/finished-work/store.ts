import type { DB } from '../../lib/db.js';
import type { FeatureStore } from '../types.js';
import type { CardStatus, JobFacts } from './rules.js';

/**
 * What the Finished-work queue keeps: one row per card, in CodeWorks' own database (state shared by every screen, not a
 * document in a project). `facts` is the frozen summary, so a card still reads right after the events are gone (30 days) or
 * CodeWorks restarts.
 */

export const CARDS = 'f_finished_work__cards';
export const KEEP_REVIEWED_MS = 90 * 86_400_000;
const MAX_CARDS = 2000;

export interface Card {
  id: number;
  sessionId: string;
  /** The project's name as sessions show it, and its folder (a copy's project when the session runs in an own copy). */
  project: string;
  projectPath: string;
  /** The session's name when the card was last made. */
  label: string;
  /** The own copy the session worked in (its folder), if any: Land merges it. */
  copy: string | null;
  status: CardStatus;
  parkedUntil: number | null;
  firstAt: number;
  lastAt: number;
  /** The id of the last stop event folded in (a repeated stop is not folded twice). */
  lastEvent: number;
  facts: JobFacts;
  /** The note sent back, or how it was dealt with ("Merged into main"). */
  note: string;
  reviewedAt: number | null;
}

interface Row {
  id: number; session_id: string; project: string; project_path: string; label: string; copy_path: string | null; status: string;
  parked_until: number | null; first_at: number; last_at: number; last_event: number; facts: string; note: string; reviewed_at: number | null;
}

export function migrate(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${CARDS} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      project TEXT NOT NULL,
      project_path TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      copy_path TEXT,
      status TEXT NOT NULL,
      parked_until INTEGER,
      first_at INTEGER NOT NULL,
      last_at INTEGER NOT NULL,
      last_event INTEGER NOT NULL DEFAULT 0,
      facts TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      reviewed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS ${CARDS}_session ON ${CARDS}(session_id, status);
    CREATE INDEX IF NOT EXISTS ${CARDS}_project ON ${CARDS}(project_path);
  `);
}

const parse = (j: string): JobFacts | null => {
  try {
    const f = JSON.parse(j) as Partial<JobFacts>;
    if (!f || typeof f !== 'object') return null;
    return {
      asked: typeof f.asked === 'string' ? f.asked : '', reply: typeof f.reply === 'string' ? f.reply : '',
      files: Array.isArray(f.files) ? f.files : [], fileCount: Number(f.fileCount) || 0, commits: Array.isArray(f.commits) ? f.commits : [],
      turns: Number(f.turns) || 1, lastEditAt: typeof f.lastEditAt === 'number' ? f.lastEditAt : null, lastCheckAt: typeof f.lastCheckAt === 'number' ? f.lastCheckAt : null,
      failedChecks: Array.isArray(f.failedChecks) ? f.failedChecks.filter((x) => typeof x === 'string') : [],
    };
  } catch { return null; }
};

const STATUSES = new Set(['open', 'sent_back', 'parked', 'reviewed']);
function card(r: Row): Card | null {
  const facts = parse(r.facts);
  if (!facts || !STATUSES.has(r.status)) return null;
  return {
    id: r.id, sessionId: r.session_id, project: r.project, projectPath: r.project_path, label: r.label, copy: r.copy_path, status: r.status as CardStatus,
    parkedUntil: r.parked_until, firstAt: r.first_at, lastAt: r.last_at, lastEvent: r.last_event, facts, note: r.note, reviewedAt: r.reviewed_at,
  };
}

export function allCards(db: DB): Card[] {
  return (db.prepare(`SELECT * FROM ${CARDS} ORDER BY first_at, id`).all() as Row[]).map(card).filter((c): c is Card => !!c);
}
export function cardById(db: DB, id: number): Card | null {
  const r = db.prepare(`SELECT * FROM ${CARDS} WHERE id = ?`).get(id) as Row | undefined;
  return r ? card(r) : null;
}
/** The card a session's next turn joins: its newest card that is not reviewed. */
export function joinable(db: DB, sessionId: string): Card | null {
  const r = db.prepare(`SELECT * FROM ${CARDS} WHERE session_id = ? AND status <> 'reviewed' ORDER BY id DESC LIMIT 1`).get(sessionId) as Row | undefined;
  return r ? card(r) : null;
}

export function insertCard(db: DB, c: Omit<Card, 'id'>): number {
  const r = db.prepare(`INSERT INTO ${CARDS} (session_id, project, project_path, label, copy_path, status, parked_until, first_at, last_at, last_event, facts, note, reviewed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(c.sessionId, c.project, c.projectPath, c.label, c.copy, c.status, c.parkedUntil, c.firstAt, c.lastAt, c.lastEvent, JSON.stringify(c.facts), c.note, c.reviewedAt);
  return Number(r.lastInsertRowid);
}

/** A turn joined the card: the card is open again (a sent-back job that finished again, or a parked one that changed). */
export function updateJoined(db: DB, id: number, f: { facts: JobFacts; lastAt: number; lastEvent: number; label: string; copy: string | null }): void {
  db.prepare(`UPDATE ${CARDS} SET facts = ?, last_at = ?, last_event = ?, label = ?, copy_path = ?, status = CASE WHEN status = 'sent_back' THEN 'open' ELSE status END, parked_until = CASE WHEN status = 'sent_back' THEN NULL ELSE parked_until END WHERE id = ?`)
    .run(JSON.stringify(f.facts), f.lastAt, f.lastEvent, f.label, f.copy, id);
}

export function setStatus(db: DB, id: number, s: { status: CardStatus; parkedUntil?: number | null; note?: string; reviewedAt?: number | null }): void {
  db.prepare(`UPDATE ${CARDS} SET status = ?, parked_until = ?, note = COALESCE(?, note), reviewed_at = ? WHERE id = ?`)
    .run(s.status, s.status === 'parked' || s.status === 'sent_back' ? (s.parkedUntil ?? null) : null, s.note ?? null, s.status === 'reviewed' ? (s.reviewedAt ?? Date.now()) : null, id);
}

/** Reviewed cards past their keeping time go, and the table never holds more than MAX_CARDS (the oldest reviewed first). */
export function prune(db: DB, now: number): number {
  let n = db.prepare(`DELETE FROM ${CARDS} WHERE status = 'reviewed' AND reviewed_at < ?`).run(now - KEEP_REVIEWED_MS).changes;
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM ${CARDS}`).get() as { n: number }).n;
  if (total > MAX_CARDS) n += db.prepare(`DELETE FROM ${CARDS} WHERE id IN (SELECT id FROM ${CARDS} WHERE status = 'reviewed' ORDER BY reviewed_at LIMIT ?)`).run(total - MAX_CARDS).changes;
  return n;
}

export function eraseProject(db: DB, projectPath: string): void {
  db.prepare(`DELETE FROM ${CARDS} WHERE project_path = ?`).run(projectPath);
}

export const stores: FeatureStore[] = [{
  name: 'Finished-work cards',
  where: 'db',
  perProject: true,
  prune: (ctx, now) => prune(ctx.db, now),
  eraseProject: (ctx, projectPath) => { eraseProject(ctx.db, projectPath); },
  exportProject: (ctx, projectPath) => {
    const list = allCards(ctx.db).filter((c) => c.projectPath === projectPath);
    return list.length ? [{ path: 'finished-work.json', data: JSON.stringify(list, null, 2) + '\n' }] : [];
  },
}];

/** How many cards of a project are not dealt with (the cap on cards per project). */
export function openCount(db: DB, projectPath: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${CARDS} WHERE project_path = ? AND status <> 'reviewed'`).get(projectPath) as { n: number }).n;
}
