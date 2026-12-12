import Database from 'better-sqlite3';
import path from 'node:path';
import { DATA_DIR } from '../config.js';
import type { CwEvent, NewCwEvent } from './events.js';
import { plainLink } from './plainLink.js';

export type DB = Database.Database;

export function openDb(file = path.join(DATA_DIR, 'codeworks.db')): DB {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      session_id TEXT NOT NULL DEFAULT '',
      project TEXT NOT NULL DEFAULT '',
      agent TEXT NOT NULL DEFAULT 'main',
      kind TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS events_session ON events(session_id, id);
    CREATE INDEX IF NOT EXISTS events_kind ON events(kind, id);
    CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS auth_sessions (
      id TEXT PRIMARY KEY, csrf TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS clipboard (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      text TEXT NOT NULL,
      hash TEXT NOT NULL UNIQUE,
      source TEXT NOT NULL DEFAULT '',
      pinned INTEGER NOT NULL DEFAULT 0,
      secret INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS clipboard_order ON clipboard(pinned, ts);
    CREATE TABLE IF NOT EXISTS errors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fingerprint TEXT NOT NULL UNIQUE,
      source TEXT NOT NULL,
      project TEXT NOT NULL DEFAULT '',
      level TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL,
      file TEXT,
      line INTEGER,
      url TEXT,
      count INTEGER NOT NULL DEFAULT 1,
      first_seen INTEGER NOT NULL,
      last_seen INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      status_at INTEGER,
      came_back INTEGER NOT NULL DEFAULT 0,
      samples TEXT NOT NULL DEFAULT '[]'
    );
    CREATE INDEX IF NOT EXISTS errors_seen ON errors(status, last_seen);
  `);
  // Columns added after a table was first made: CREATE TABLE IF NOT EXISTS leaves an older database's table as it was.
  // The box an event came from; NULL means this server itself.
  addColumn(db, 'events', 'host', 'TEXT');
  // 1 for a login CodeWorks' own sign-in made (lib/auth.ts createSession: the password sign-in, the clean edition's
  // Welcome page); 0 for any other row, such as one an e2e run mints straight into this table, which counts as a test run
  // (lib/testRuns.ts isTestRun): what a test run makes is thrown away, so nothing outside CodeWorks hears of it. The
  // logins there when the column came are marked 1, so no one's login changes. The write lock is taken first (immediate),
  // so a write another program makes meanwhile waits instead of failing this start.
  db.transaction(() => {
    if (addColumn(db, 'auth_sessions', 'real_login', 'INTEGER NOT NULL DEFAULT 0')) db.exec('UPDATE auth_sessions SET real_login = 1');
  }).immediate();
  return db;
}

/** Add a column to an existing table unless it already has it (each start checks; adding is done once). True when added now. */
export function addColumn(db: DB, table: string, column: string, type: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (cols.some((c) => c.name === column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  return true;
}

export class EventStore {
  private insert;
  constructor(private db: DB) {
    this.insert = db.prepare(
      'INSERT INTO events (ts, session_id, project, agent, kind, summary, payload, host) VALUES (?,?,?,?,?,?,?,?)',
    );
  }
  add(e: NewCwEvent): CwEvent {
    const info = this.insert.run(e.ts, e.session_id, e.project, e.agent, e.kind, e.summary, JSON.stringify(e.payload ?? {}), e.host ?? null);
    return { ...e, id: Number(info.lastInsertRowid) };
  }
  query(opts: { sinceId?: number; beforeId?: number; session?: string; kind?: string; q?: string; limit?: number } = {}): CwEvent[] {
    const where: string[] = [];
    const args: unknown[] = [];
    if (opts.sinceId) { where.push('id > ?'); args.push(opts.sinceId); }
    if (opts.beforeId) { where.push('id < ?'); args.push(opts.beforeId); }
    if (opts.session) { where.push('session_id = ?'); args.push(opts.session); }
    if (opts.kind) { where.push('kind = ?'); args.push(opts.kind); }
    if (opts.q) { where.push('(summary LIKE ? OR payload LIKE ?)'); args.push(`%${opts.q}%`, `%${opts.q}%`); }
    const limit = Math.min(Math.max(opts.limit ?? 200, 1), 2000);
    const sql = `SELECT * FROM events ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ${limit}`;
    const rows = this.db.prepare(sql).all(...args) as Array<Omit<CwEvent, 'payload' | 'host'> & { payload: string; host: string | null }>;
    // host is left out for this server's own events, as everywhere else (CwEvent.host absent: this box).
    return rows.reverse().map(({ host, ...r }) => ({ ...r, payload: safeJson(r.payload), ...(host ? { host } : {}) }));
  }
  /**
   * A session's MCP questions (Elicitation) keep their sign-in link only while the question is open: afterwards each row's
   * link loses its query string and fragment, where a one-time code would be (hearEvents.ts plainLink).
   */
  scrubLinks(sessionId: string): number {
    const rows = this.db.prepare("SELECT id, payload FROM events WHERE session_id = ? AND kind = 'elicitation' AND payload LIKE '%\"url\"%'").all(sessionId) as Array<{ id: number; payload: string }>;
    const upd = this.db.prepare('UPDATE events SET payload = ? WHERE id = ?');
    let n = 0;
    for (const r of rows) {
      const p = safeJson(r.payload) as Record<string, unknown> | null;
      if (!p || typeof p.url !== 'string') continue;
      const plain = plainLink(p.url);
      if (plain === p.url) continue;
      upd.run(JSON.stringify({ ...p, url: plain }), r.id);
      n++;
    }
    return n;
  }
  /** Retention: drop events older than `days` (captured commands and outputs shouldn't live forever). */
  prune(days = 30, now = Date.now()): number {
    return this.db.prepare('DELETE FROM events WHERE ts < ?').run(now - days * 86400_000).changes;
  }
  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n;
  }
}

export class KV {
  constructor(private db: DB) {}
  get<T>(k: string, fallback: T): T {
    const row = this.db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as { v: string } | undefined;
    return row ? (safeJson(row.v) as T) : fallback;
  }
  set(k: string, v: unknown): void {
    this.db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v));
  }
}

export function safeJson(s: string): unknown {
  try { return JSON.parse(s); } catch { return s; }
}
