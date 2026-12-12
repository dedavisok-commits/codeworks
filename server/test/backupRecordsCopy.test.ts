import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { LOOK_MAX, SECRET_KV_NAME, cleanRecordsCopy } from '../src/features/backups/recordsCopy.js';
import { DONE_KEY, ROWS, TEXT, migrate } from '../src/features/fleet-search/store.js';

// The backup's copy of CodeWorks' records (a security follow-up): the clipboard, login sessions, kv
// secrets are gone from the copy; everything else stays.

let root: string;
beforeEach(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwbkrec-'))); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

function records(): Database.Database {
  const db = new Database(path.join(root, 'copy.db'));
  db.exec(`
    CREATE TABLE events (id INTEGER PRIMARY KEY, project TEXT, summary TEXT, payload TEXT, ts INTEGER);
    CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT);
    CREATE TABLE auth_sessions (id TEXT PRIMARY KEY, csrf TEXT);
    CREATE TABLE clipboard (id INTEGER PRIMARY KEY, text TEXT);
    CREATE TABLE errors (id INTEGER PRIMARY KEY, project TEXT, message TEXT);
    CREATE TABLE f_demo__rows (project TEXT, note);
    CREATE TABLE f_typed__rows (n INTEGER, b BLOB, r REAL);
    CREATE VIRTUAL TABLE f_search__fts USING fts5(body);
  `);
  const ev = db.prepare('INSERT INTO events (project, summary, payload, ts) VALUES (?, ?, ?, 1)');
  ev.run('demo', 'Edited a file', '{}');
  ev.run('HushProj', 'Edited a file', '{}');
  ev.run('demo', 'Opened /srv/www/hushproj/index.php', '{}');
  ev.run('demo', 'ok', '{"cwd":"/srv/www/hushproj"}');
  db.prepare('INSERT INTO errors (project, message) VALUES (?, ?)').run('hushproj', 'x');
  db.prepare('INSERT INTO errors (project, message) VALUES (?, ?)').run('demo', 'y');
  db.prepare('INSERT INTO f_demo__rows VALUES (?, ?)').run('demo', 'fine');
  db.prepare('INSERT INTO f_demo__rows VALUES (?, ?)').run('demo', 'about hushproj');
  // Declared types never hide a value: text in an INTEGER column, and a BLOB holding UTF-8 text.
  const typed = db.prepare('INSERT INTO f_typed__rows VALUES (?, ?, ?)');
  typed.run(1, Buffer.from('fine bytes'), 1.5);
  typed.run('hushproj in an int column', null, 0);
  typed.run(2, Buffer.from('bytes about /srv/www/hushproj/x', 'utf8'), 0);
  db.prepare('INSERT INTO f_search__fts (body) VALUES (?)').run('plain words');
  db.prepare('INSERT INTO f_search__fts (body) VALUES (?)').run('words about HUSHPROJ');
  const kv = db.prepare('INSERT INTO kv VALUES (?, ?)');
  kv.run('settings', JSON.stringify({ projectRoots: ['/srv/www'] }));
  kv.run('sessionKeys', JSON.stringify([{ hash: 'a'.repeat(64) }]));
  kv.run('loginsRevoked', '[]');
  kv.run('recentFolders', JSON.stringify(['/srv/www/demo']));
  kv.run('portLabels', JSON.stringify({ note: 'sk-ant-api03-' + 'A1b2C3d4'.repeat(10) }));
  db.prepare('INSERT INTO auth_sessions VALUES (?, ?)').run('s', 'c');
  db.prepare('INSERT INTO clipboard (text) VALUES (?)').run('copied');
  return db;
}

describe('cleanRecordsCopy', () => {
  it('empties logins and the clipboard, drops kv secrets, and keeps every other row', () => {
    const db = records();
    try {
      const r = cleanRecordsCopy(db);
      const col = (sql: string) => db.prepare(sql).pluck().all();
      expect(col('SELECT COUNT(*) FROM auth_sessions')).toEqual([0]);
      expect(col('SELECT COUNT(*) FROM clipboard')).toEqual([0]);
      expect(col('SELECT COUNT(*) FROM events')).toEqual([4]);
      expect(col('SELECT COUNT(*) FROM errors')).toEqual([2]);
      expect(col('SELECT COUNT(*) FROM f_demo__rows')).toEqual([2]);
      // The full-text table and all its shadow tables are gone: an index keeps the words of rows deleted from it.
      expect(col("SELECT name FROM sqlite_master WHERE name LIKE 'f_search__fts%'")).toEqual([]);
      expect(col('SELECT COUNT(*) FROM f_typed__rows')).toEqual([3]);
      expect((col('SELECT k FROM kv ORDER BY k') as string[])).toEqual(['recentFolders', 'settings']);
      expect(r).toMatchObject({ kvDropped: 3, virtualDropped: 1 });
      expect(col('PRAGMA integrity_check')).toEqual(['ok']);
    } finally { db.close(); }
  });
  it("Fleet search's index goes with its rows and its place in the event record, so a restore indexes again from the start", () => {
    const db = records();
    try {
      migrate(db as never);
      db.prepare(`INSERT INTO ${ROWS} (event_id, ts, session_id, project, folder, kind, tool, label) VALUES (1, 1, 's', 'demo', '/d', 'k', 't', 'l')`).run();
      db.prepare(`INSERT INTO ${TEXT} (rowid, body) VALUES (1, 'some words')`).run();
      db.prepare('INSERT INTO kv VALUES (?, ?)').run(DONE_KEY, '1');
      cleanRecordsCopy(db);
      expect(db.prepare('SELECT name FROM sqlite_master WHERE name LIKE ?').pluck().all(`${TEXT}%`)).toEqual([]);
      expect(db.prepare(`SELECT COUNT(*) FROM ${ROWS}`).pluck().get()).toBe(0);
      expect(db.prepare('SELECT COUNT(*) FROM kv WHERE k = ?').pluck().get(DONE_KEY)).toBe(0);
      migrate(db as never); // what the feature does at start: the index is there again, empty, and is filled from the events
      expect(db.prepare(`SELECT COUNT(*) FROM ${TEXT}`).pluck().get()).toBe(0);
    } finally { db.close(); }
  });
  it('fails whole when a part cannot be cleaned (fail closed)', () => {
    const db = new Database(path.join(root, 'bare.db'));
    try {
      db.exec('CREATE TABLE events (project TEXT)'); // no kv, no clipboard: not a records copy
      expect(() => cleanRecordsCopy(db)).toThrow();
    } finally { db.close(); }
  });
  it('names and texts', () => {
    expect(SECRET_KV_NAME.test('sessionKeys')).toBe(true);
    expect(SECRET_KV_NAME.test('loginsRevoked')).toBe(true);
    expect(SECRET_KV_NAME.test('recentFolders')).toBe(false);
  });
  it('a kv value over the limit is dropped, not checked by its ends; one just under it is checked whole', () => {
    const db = records();
    try {
      db.prepare('INSERT INTO kv VALUES (?, ?)').run('big', JSON.stringify({ t: 'word '.repeat(200_000) }));
      // A key in the middle of a long value: the old check looked only at the two ends.
      const mid = 'word '.repeat(20_000) + 'sk-ant-api03-' + 'A1b2C3d4'.repeat(10) + ' word'.repeat(20_000);
      expect(mid.length).toBeLessThan(LOOK_MAX);
      db.prepare('INSERT INTO kv VALUES (?, ?)').run('middle', JSON.stringify({ t: mid }));
      db.prepare('INSERT INTO kv VALUES (?, ?)').run('plainLong', JSON.stringify({ t: 'word '.repeat(40_000) }));
      const t0 = Date.now();
      cleanRecordsCopy(db);
      expect(Date.now() - t0).toBeLessThan(10_000);
      const keys = db.prepare('SELECT k FROM kv').pluck().all() as string[];
      expect(keys).not.toContain('big');
      expect(keys).not.toContain('middle');
      expect(keys).toContain('plainLong');
    } finally { db.close(); }
  });
  it('a virtual table that cannot be dropped fails the copy (fail closed)', () => {
    const db = records();
    try {
      db.unsafeMode(true);
      db.pragma('writable_schema = ON');
      db.prepare("INSERT INTO sqlite_master (type, name, tbl_name, rootpage, sql) VALUES ('table', 'f_odd__vt', 'f_odd__vt', 0, 'CREATE VIRTUAL TABLE f_odd__vt USING no_such_module(x)')").run();
      db.pragma('writable_schema = OFF');
      db.unsafeMode(false);
    } finally { db.close(); }
    const again = new Database(path.join(root, 'copy.db'));
    try { expect(() => cleanRecordsCopy(again)).toThrow(); } finally { again.close(); }
  });
});
