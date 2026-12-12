import crypto from 'node:crypto';
import { addColumn, type DB } from '../../lib/db.js';
import { JOURNAL_KINDS, type Draft, type JournalKind } from './record.js';

/**
 * The work journal's saved lines, in CodeWorks' own database: the one saved-moments store of the session-record
 * lane. Session blame, Session replay (47) and the Proof packet (45) read moments from here instead of keeping
 * their own copies (docs/pending decision "One saved-moments store").
 *
 * Why the database and not the project's .codeworks folder: it stays out of the project, so the project's own edits, git
 * and anything that copies or cleans the folder never touch it. It is not out of reach: a session runs as the same user
 * account as CodeWorks, so a session set on it could still change the database. Why a copy at all: CodeWorks' event log is
 * pruned after 30 days and Claude Code deletes its own logs after its cleanup period, so a term-long record can't be
 * rebuilt afterwards.
 *
 * Each project's lines form a chain: every line carries a fingerprint (SHA-256) of its own fields and of the line before
 * it, so a line changed or taken out in the middle shows when the chain is checked. The limits, said in Help and in the
 * packet: lines removed from the END (or the whole journal deleted and a fresh one started) leave a chain that still
 * checks; and whoever controls this server can rewrite the whole chain and work out new fingerprints. So the chain only
 * shows careless or accidental changes, unless the newest fingerprint was handed to someone else at the time.
 *
 * Recording is per project and off until the owner turns it on (the dialog's switch, or the feature's "Record new
 * projects" setting): the projects table says which project records, since when, and whether its owner has seen the
 * one-time notice that it started.
 */

export const ENTRIES = 'f_work_journal__entries';
/**
 * Which feature keeps a line (`wanted_by`): the work journal's own lines ('work-journal', or NULL for lines kept before the
 * column was added), or another feature's saved moments in the same store ('session-blame'). Each feature reads, prunes and
 * erases only its own; the journal's fingerprint chain runs over the journal's lines only.
 */
export const JOURNAL = 'work-journal';
const MINE = "(wanted_by IS NULL OR wanted_by = 'work-journal')";
export const PROJECTS = 'f_work_journal__projects';

/** Steps kept per project per calendar month; past it, steps that month are left out (other kinds are always kept). */
export const STEPS_PER_MONTH = 20_000;
/** The most lines one project keeps; past it, the oldest go (prune). */
export const MAX_LINES = 250_000;

export interface Entry {
  id: number;
  project: string;
  session: string;
  ts: number;
  kind: JournalKind;
  text: string;
  detail: Record<string, unknown> | null;
  /** The detail as stored (the text its fingerprint was worked out from). */
  detailText: string | null;
  mode: string | null;
  prev: string;
  hash: string;
}

interface Row { id: number; project: string; session_id: string; ts: number; kind: string; text: string; detail: string | null; mode: string | null; prev_hash: string; hash: string }

export function migrate(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${ENTRIES} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      session_id TEXT NOT NULL DEFAULT '',
      ts INTEGER NOT NULL,
      kind TEXT NOT NULL,
      text TEXT NOT NULL DEFAULT '',
      detail TEXT,
      mode TEXT,
      prev_hash TEXT NOT NULL DEFAULT '',
      hash TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ${ENTRIES}_project ON ${ENTRIES}(project, id);
    CREATE INDEX IF NOT EXISTS ${ENTRIES}_session ON ${ENTRIES}(session_id, ts);
    CREATE INDEX IF NOT EXISTS ${ENTRIES}_ts ON ${ENTRIES}(ts);
    CREATE TABLE IF NOT EXISTS ${PROJECTS} (
      project TEXT PRIMARY KEY,
      recording INTEGER NOT NULL,
      started INTEGER NOT NULL,
      noticed INTEGER NOT NULL DEFAULT 0,
      changed INTEGER NOT NULL
    );
  `);
  addColumn(db, ENTRIES, 'wanted_by', 'TEXT');
  db.exec(`CREATE INDEX IF NOT EXISTS ${ENTRIES}_wanted ON ${ENTRIES}(wanted_by, project, kind)`);
}

/**
 * A line's fingerprint: SHA-256 (hex) of the previous line's fingerprint and the line's own fields, as
 * `prev + "\n" + JSON.stringify([ts, session, kind, text, detail, mode])`, where detail is the stored JSON text (or null).
 * The recipe is in Help, so anyone with the raw lines can check them.
 */
export function fingerprint(prev: string, ts: number, session: string, kind: string, text: string, detail: string | null, mode: string | null): string {
  return crypto.createHash('sha256').update(`${prev}\n${JSON.stringify([ts, session, kind, text, detail, mode])}`).digest('hex');
}

const toEntry = (r: Row): Entry => {
  let detail: Record<string, unknown> | null = null;
  if (r.detail) { try { detail = JSON.parse(r.detail) as Record<string, unknown>; } catch { detail = null; } }
  return { id: r.id, project: r.project, session: r.session_id, ts: r.ts, kind: r.kind as JournalKind, text: r.text, detail, detailText: r.detail, mode: r.mode, prev: r.prev_hash, hash: r.hash };
};

/* ------------------------------------------------ Which projects record ------------------------------------------------ */

export type ProjectState = 'recording' | 'paused' | 'off';
export interface ProjectRow { project: string; state: ProjectState; started: number | null; noticed: boolean }

/** A row's state: paused only when the project has lines of its own (it recorded before); a row turned off before it ever did reads off. */
const HAS_LINES = `EXISTS (SELECT 1 FROM ${ENTRIES} e WHERE e.project = p.project AND ${MINE})`;
const rowState = (recording: number, hasLines: number): ProjectState => (recording ? 'recording' : hasLines ? 'paused' : 'off');

/**
 * A project's recording state. A project with a row follows it (recording, paused after it recorded, or off when it was
 * turned off before it recorded anything); one without records only when "Record new projects" is on (`recordNew`), and
 * is otherwise off. Its notice counts as seen until its row is made (setRecording, by "Record new projects", makes it
 * unseen).
 */
export function projectState(db: DB, project: string, recordNew: boolean): ProjectRow {
  const r = db.prepare(`SELECT recording, started, noticed, ${HAS_LINES} AS lines FROM ${PROJECTS} p WHERE project = ?`).get(project) as { recording: number; started: number; noticed: number; lines: number } | undefined;
  // No row: it hasn't started recording, so there is no "started recording" notice to see yet (Home's button agrees).
  if (!r) return { project, state: recordNew ? 'recording' : 'off', started: null, noticed: true };
  return { project, state: rowState(r.recording, r.lines), started: r.started, noticed: !!r.noticed };
}

/** Every project with a row. */
export function projectRows(db: DB): ProjectRow[] {
  return (db.prepare(`SELECT project, recording, started, noticed, ${HAS_LINES} AS lines FROM ${PROJECTS} p ORDER BY project`).all() as Array<{ project: string; recording: number; started: number; noticed: number; lines: number }>)
    .map((r) => ({ project: r.project, state: rowState(r.recording, r.lines), started: r.started, noticed: !!r.noticed }));
}

/**
 * Turn a project's recording on or off. `byOwner`: the owner did it in the dialog (so the one-time notice is already
 * seen); otherwise "Record new projects" started it and the notice shows once. Returns whether anything changed. The
 * journal gets a note on each side of a pause, and one when recording first starts.
 */
export function setRecording(db: DB, project: string, on: boolean, now: number, byOwner: boolean): boolean {
  const had = db.prepare(`SELECT recording FROM ${PROJECTS} WHERE project = ?`).get(project) as { recording: number } | undefined;
  if (had && !!had.recording === on) return false;
  if (!had && !on) {
    db.prepare(`INSERT INTO ${PROJECTS} (project, recording, started, noticed, changed) VALUES (?, 0, ?, 1, ?)`).run(project, now, now);
    return true;
  }
  if (!on) append(db, project, '', now, [{ kind: 'note', text: 'The journal was paused for this project: nothing is kept until it is turned on again.', detail: { paused: true } }]);
  if (had) db.prepare(`UPDATE ${PROJECTS} SET recording = ?, changed = ? WHERE project = ?`).run(on ? 1 : 0, now, project);
  else db.prepare(`INSERT INTO ${PROJECTS} (project, recording, started, noticed, changed) VALUES (?, 1, ?, ?, ?)`).run(project, now, byOwner ? 1 : 0, now);
  if (on) {
    const first = !had || !(db.prepare(`SELECT 1 FROM ${ENTRIES} WHERE project = ? AND ${MINE} LIMIT 1`).get(project));
    append(db, project, '', now, [{ kind: 'note', text: first
      ? (byOwner ? 'The journal started recording this project (turned on in its Work journal dialog).' : 'The journal started recording this project (the Work journal setting "Record new projects" is on).')
      : 'The journal was turned on again for this project.', detail: { started: true } }]);
  }
  return true;
}

/** The owner has seen the one-time "recording started" notice. */
export function markNoticed(db: DB, project: string): void {
  db.prepare(`UPDATE ${PROJECTS} SET noticed = 1 WHERE project = ?`).run(project);
}

/* ------------------------------------------------------- Lines ------------------------------------------------------- */

const monthStart = (ts: number) => { const d = new Date(ts); return new Date(d.getFullYear(), d.getMonth(), 1).getTime(); };

/** The steps already kept this month, per project (counted from the table once, then kept up to date). */
const stepCounts = new WeakMap<DB, Map<string, { month: number; n: number }>>();
function stepsThisMonth(db: DB, project: string, ts: number, limit: number): { month: number; n: number } {
  let by = stepCounts.get(db);
  if (!by) { by = new Map(); stepCounts.set(db, by); }
  const month = monthStart(ts);
  let c = by.get(project);
  if (!c || c.month !== month) {
    const n = (db.prepare(`SELECT count(*) AS n FROM ${ENTRIES} WHERE project = ? AND ${MINE} AND kind = 'step' AND ts >= ?`).get(project, month) as { n: number }).n;
    // The month's limit note is written once: after a restart, a note already there counts as written.
    const noted = !!db.prepare(`SELECT 1 FROM ${ENTRIES} WHERE project = ? AND ${MINE} AND kind = 'note' AND ts >= ? AND json_extract(detail, '$.limit') = 1 LIMIT 1`).get(project, month);
    c = { month, n: noted ? Math.max(n, limit + 1) : n };
    by.set(project, c);
  }
  return c;
}

/**
 * Add lines to a project's chain, in order, in one transaction. A step past this month's limit is left out; the first one
 * left out adds a note saying so (once a month). Returns the lines written.
 */
export function append(db: DB, project: string, session: string, ts: number, drafts: Draft[], limit = STEPS_PER_MONTH): Entry[] {
  if (!drafts.length) return [];
  const head = db.prepare(`SELECT hash FROM ${ENTRIES} WHERE project = ? AND ${MINE} ORDER BY id DESC LIMIT 1`);
  const ins = db.prepare(`INSERT INTO ${ENTRIES} (project, session_id, ts, kind, text, detail, mode, prev_hash, hash, wanted_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '${JOURNAL}')`);
  const out: Entry[] = [];
  db.transaction(() => {
    let prev = (head.get(project) as { hash: string } | undefined)?.hash ?? '';
    const count = stepsThisMonth(db, project, ts, limit);
    const write = (d: Draft, sess = session) => {
      const detail = d.detail ? JSON.stringify(d.detail) : null;
      const mode = d.mode ?? null;
      const hash = fingerprint(prev, ts, sess, d.kind, d.text, detail, mode);
      const r = ins.run(project, sess, ts, d.kind, d.text, detail, mode, prev, hash);
      out.push({ id: Number(r.lastInsertRowid), project, session: sess, ts, kind: d.kind, text: d.text, detail: d.detail ?? null, detailText: detail, mode, prev, hash });
      prev = hash;
    };
    for (const d of drafts) {
      if (d.kind === 'step') {
        if (count.n === limit) write({ kind: 'note', text: `This month's limit of ${limit.toLocaleString('en-US')} steps is reached: steps are left out until next month. Prompts, replies, answers, commits, tests and refusals are still kept.`, detail: { limit: true } }, '');
        count.n++;
        if (count.n > limit) continue;
      }
      write(d);
    }
  })();
  return out;
}

export interface ReadOptions { kinds?: ReadonlyArray<JournalKind>; from?: number; to?: number; session?: string; limit?: number }

function whereOf(project: string, o: ReadOptions): { sql: string; args: unknown[] } | null {
  const where = ['project = ?', MINE];
  const args: unknown[] = [project];
  if (o.kinds) {
    const k = o.kinds.filter((x) => (JOURNAL_KINDS as readonly string[]).includes(x));
    if (!k.length) return null;
    where.push(`kind IN (${k.map(() => '?').join(',')})`);
    args.push(...k);
  }
  if (o.from !== undefined) { where.push('ts >= ?'); args.push(o.from); }
  if (o.to !== undefined) { where.push('ts <= ?'); args.push(o.to); }
  if (o.session) { where.push('session_id = ?'); args.push(o.session); }
  return { sql: where.join(' AND '), args };
}

/** A project's lines in the order they were written, filtered. */
export function entries(db: DB, project: string, o: ReadOptions = {}): Entry[] {
  const w = whereOf(project, o);
  if (!w) return [];
  const lim = o.limit !== undefined ? ` LIMIT ${Math.max(0, Math.floor(o.limit))}` : '';
  return (db.prepare(`SELECT * FROM ${ENTRIES} WHERE ${w.sql} ORDER BY id${lim}`).all(...w.args) as Row[]).map(toEntry);
}

/**
 * One session's newest lines, at most `limit`, in the order written (any project): the saved moments Session replay
 * falls back on when Claude Code's own log of the session is gone. Already masked when they were kept.
 */
export function sessionEntries(db: DB, session: string, limit = 5000): Entry[] {
  if (!session) return [];
  return (db.prepare(`SELECT * FROM ${ENTRIES} WHERE session_id = ? AND ${MINE} ORDER BY id DESC LIMIT ?`).all(session, Math.max(0, Math.floor(limit))) as Row[]).map(toEntry).reverse();
}

export interface Stats {
  entries: number;
  sessions: number;
  first: number | null;
  last: number | null;
  counts: Record<JournalKind, number>;
}

/** Counts of the lines a filter takes, from the database (no lines read). */
export function stats(db: DB, project: string, o: ReadOptions = {}): Stats {
  const counts = Object.fromEntries(JOURNAL_KINDS.map((k) => [k, 0])) as Record<JournalKind, number>;
  const w = whereOf(project, o);
  if (!w) return { entries: 0, sessions: 0, first: null, last: null, counts };
  for (const r of db.prepare(`SELECT kind, count(*) AS n FROM ${ENTRIES} WHERE ${w.sql} GROUP BY kind`).all(...w.args) as Array<{ kind: string; n: number }>) {
    if (r.kind in counts) counts[r.kind as JournalKind] = r.n;
  }
  const t = db.prepare(`SELECT count(*) AS n, count(DISTINCT nullif(session_id, '')) AS s, min(ts) AS first, max(ts) AS last FROM ${ENTRIES} WHERE ${w.sql}`).get(...w.args) as { n: number; s: number; first: number | null; last: number | null };
  return { entries: t.n, sessions: t.s, first: t.first, last: t.last, counts };
}

/** Each session's tokens over the lines a filter takes: the highest count its replies recorded. */
export function tokensBySession(db: DB, project: string, o: ReadOptions = {}): Record<string, number> {
  const w = whereOf(project, { ...o, kinds: ['reply'] });
  if (!w || (o.kinds && !o.kinds.includes('reply'))) return {};
  const out: Record<string, number> = {};
  for (const r of db.prepare(`SELECT session_id AS s, max(json_extract(detail, '$.tokens')) AS t FROM ${ENTRIES} WHERE ${w.sql} AND json_valid(detail) GROUP BY session_id`).all(...w.args) as Array<{ s: string; t: number | null }>) {
    if (typeof r.t === 'number') out[r.s] = r.t;
  }
  return out;
}

export interface Summary extends Stats, ProjectRow {
  /** The newest line's fingerprint ('' when the journal is empty). */
  head: string;
}

export function summary(db: DB, project: string, recordNew: boolean): Summary {
  return { ...stats(db, project), ...projectState(db, project, recordNew), head: headOf(db, project) };
}

const headOf = (db: DB, project: string) => (db.prepare(`SELECT hash FROM ${ENTRIES} WHERE project = ? AND ${MINE} ORDER BY id DESC LIMIT 1`).get(project) as { hash: string } | undefined)?.hash ?? '';

export interface ChainCheck {
  ok: boolean;
  checked: number;
  /** The first line whose fingerprint doesn't match (its number among the lines kept, from 1), when not ok. */
  brokenAt?: number;
  /** When the broken line was written. */
  brokenTs?: number;
  /**
   * The first line kept follows lines that are gone: the check starts from it. The keeping rule (prune) removes lines this
   * way, and lines deleted from the start any other way look the same (nothing here can tell them apart).
   */
  trimmed?: boolean;
  head: string;
}

/** Work every fingerprint out again, from the first line kept on. Never cached: a preview doesn't check at all. */
export function checkChain(db: DB, project: string): ChainCheck {
  let prev: string | null = null;
  let i = 0;
  let trimmed = false;
  for (const r of db.prepare(`SELECT * FROM ${ENTRIES} WHERE project = ? AND ${MINE} ORDER BY id`).iterate(project) as IterableIterator<Row>) {
    i++;
    if (prev === null) { trimmed = r.prev_hash !== ''; prev = r.prev_hash; }
    if (r.prev_hash !== prev || fingerprint(prev, r.ts, r.session_id, r.kind, r.text, r.detail, r.mode) !== r.hash) {
      return { ok: false, checked: i, brokenAt: i, brokenTs: r.ts, head: prev, ...(trimmed ? { trimmed } : {}) };
    }
    prev = r.hash;
  }
  return { ok: true, checked: i, head: prev ?? '', ...(trimmed ? { trimmed } : {}) };
}

/* ------------------------------------------------ Removing lines ------------------------------------------------ */

const SECURE: Record<number, string> = { 0: 'OFF', 1: 'ON', 2: 'FAST' };

/**
 * Run a delete with SQLite told to overwrite the freed space (secure_delete), then put that setting back exactly as it
 * was. Returns the rows deleted.
 */
export function secureDelete(db: DB, run: () => number): number {
  const before = Number(db.pragma('secure_delete', { simple: true }));
  try {
    db.pragma('secure_delete = ON');
    return db.transaction(run)();
  } finally {
    db.pragma(`secure_delete = ${SECURE[before] ?? 'OFF'}`);
  }
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Fold the write-ahead log into the database and empty it, so deleted text isn't left in the log file. A reader can hold
 * it (busy): try again a few times, a moment apart. True when it went through.
 */
export async function checkpoint(db: DB, tries = 10, waitMs = 200): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    try {
      const r = db.pragma('wal_checkpoint(TRUNCATE)') as Array<{ busy: number }>;
      if (!r[0] || r[0].busy === 0) return true;
    } catch { /* locked: try again */ }
    if (i < tries - 1) await pause(waitMs);
  }
  return false;
}

/**
 * Delete a project's whole journal and its recording row. It really deletes: the freed space is overwritten and the
 * write-ahead log is emptied (`wiped`: false when the log couldn't be emptied yet; SQLite empties it at a later checkpoint).
 */
export async function eraseProject(db: DB, project: string): Promise<{ deleted: number; wiped: boolean }> {
  const deleted = secureDelete(db, () => {
    const n = db.prepare(`DELETE FROM ${ENTRIES} WHERE project = ? AND ${MINE}`).run(project).changes;
    db.prepare(`DELETE FROM ${PROJECTS} WHERE project = ?`).run(project);
    return n;
  });
  stepCounts.get(db)?.delete(project);
  return { deleted, wiped: await checkpoint(db) };
}

/** Empty a project's lines but keep its recording row (the dialog's Delete: a paused or recording journal stays so). */
export async function eraseLines(db: DB, project: string): Promise<{ deleted: number; wiped: boolean }> {
  const deleted = secureDelete(db, () => db.prepare(`DELETE FROM ${ENTRIES} WHERE project = ? AND ${MINE}`).run(project).changes);
  stepCounts.get(db)?.delete(project);
  return { deleted, wiped: await checkpoint(db) };
}

/**
 * The keeping rule: lines older than `keepDays` (0: no age limit) go, and past MAX_LINES a project's oldest go. Returns
 * how many went. The chain then starts after them (checkChain says `trimmed`).
 */
export async function pruneLines(db: DB, now: number, keepDays: number, maxLines = MAX_LINES): Promise<number> {
  const n = secureDelete(db, () => {
    let gone = 0;
    if (keepDays > 0) gone += db.prepare(`DELETE FROM ${ENTRIES} WHERE ${MINE} AND ts < ?`).run(now - keepDays * 86_400_000).changes;
    for (const r of db.prepare(`SELECT project, count(*) AS n FROM ${ENTRIES} WHERE ${MINE} GROUP BY project HAVING count(*) > ?`).all(maxLines) as Array<{ project: string; n: number }>) {
      gone += db.prepare(`DELETE FROM ${ENTRIES} WHERE id IN (SELECT id FROM ${ENTRIES} WHERE project = ? AND ${MINE} ORDER BY id LIMIT ?)`).run(r.project, r.n - maxLines).changes;
    }
    return gone;
  });
  if (n) await checkpoint(db);
  return n;
}

/* ---------------------------------- Other features' saved moments in the same store ---------------------------------- */

/** A saved moment another feature keeps here (Session blame's commits). Standalone: never part of the journal's chain. */
export interface Moment { project: string; session: string; ts: number; kind: string; text: string; detail: Record<string, unknown> | null }

/** Save one moment for `owner` (a feature id other than the journal's). Its fingerprint is of itself alone. */
export function saveMoment(db: DB, owner: string, m: Moment): Entry {
  if (owner === JOURNAL) throw new Error('The journal keeps its lines with append()');
  const detail = m.detail ? JSON.stringify(m.detail) : null;
  const hash = fingerprint('', m.ts, m.session, m.kind, m.text, detail, null);
  const r = db.prepare(`INSERT INTO ${ENTRIES} (project, session_id, ts, kind, text, detail, mode, prev_hash, hash, wanted_by) VALUES (?, ?, ?, ?, ?, ?, NULL, '', ?, ?)`)
    .run(m.project, m.session, m.ts, m.kind, m.text, detail, hash, owner);
  return { id: Number(r.lastInsertRowid), project: m.project, session: m.session, ts: m.ts, kind: m.kind as JournalKind, text: m.text, detail: m.detail, detailText: detail, mode: null, prev: '', hash };
}

/** `owner`'s moments of one project and kind, newest first, at most `limit`. */
export function momentsOf(db: DB, owner: string, project: string, kind: string, limit = 5000): Entry[] {
  return (db.prepare(`SELECT * FROM ${ENTRIES} WHERE wanted_by = ? AND project = ? AND kind = ? ORDER BY id DESC LIMIT ?`).all(owner, project, kind, Math.max(0, Math.floor(limit))) as Row[]).map(toEntry);
}

/**
 * `owner`'s moments of one project and kind whose detail has these values (and, given, this text), newest first, at most
 * `limit`: found in the whole store, not only among the newest moments.
 */
export function momentsWhere(db: DB, owner: string, project: string, kind: string, match: { detail?: Record<string, string | number>; text?: string }, limit = 100): Entry[] {
  const where = ['wanted_by = ?', 'project = ?', 'kind = ?'];
  const args: unknown[] = [owner, project, kind];
  for (const [k, v] of Object.entries(match.detail ?? {})) {
    if (!/^[A-Za-z0-9_]+$/.test(k)) throw new Error('detail key must be a plain name');
    where.push(`json_extract(detail, '$.${k}') = ?`); args.push(v);
  }
  if (match.text !== undefined) { where.push('text = ?'); args.push(match.text); }
  return (db.prepare(`SELECT * FROM ${ENTRIES} WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`).all(...args, Math.max(0, Math.floor(limit))) as Row[]).map(toEntry);
}

/** Erase `owner`'s moments (of one project, or older than `before`): really deleted, as the journal's own. */
export async function eraseMoments(db: DB, owner: string, o: { project?: string; before?: number }): Promise<number> {
  if (owner === JOURNAL) throw new Error("The journal's lines are erased with eraseProject() and pruneLines()");
  const where = ['wanted_by = ?'];
  const args: unknown[] = [owner];
  if (o.project !== undefined) { where.push('project = ?'); args.push(o.project); }
  if (o.before !== undefined) { where.push('ts < ?'); args.push(o.before); }
  const n = secureDelete(db, () => db.prepare(`DELETE FROM ${ENTRIES} WHERE ${where.join(' AND ')}`).run(...args).changes);
  if (n) await checkpoint(db);
  return n;
}

/** Keep at most `max` of `owner`'s moments of one project: the oldest past it go (really deleted). Returns how many went. */
export async function capMoments(db: DB, owner: string, project: string, max: number): Promise<number> {
  if (owner === JOURNAL) throw new Error("The journal's lines are capped by pruneLines()");
  const n = (db.prepare(`SELECT count(*) AS n FROM ${ENTRIES} WHERE wanted_by = ? AND project = ?`).get(owner, project) as { n: number }).n;
  if (n <= max) return 0;
  const gone = secureDelete(db, () => db.prepare(`DELETE FROM ${ENTRIES} WHERE id IN (SELECT id FROM ${ENTRIES} WHERE wanted_by = ? AND project = ? ORDER BY id LIMIT ?)`).run(owner, project, n - max).changes);
  if (gone) await checkpoint(db);
  return gone;
}
