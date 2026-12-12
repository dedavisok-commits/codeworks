import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventStore, openDb } from '../src/lib/db.js';

// The events table keeps the box an event came from: a host column, added to a database
// made before it existed, NULL for this server's own events.

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwdb-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const ev = (o: { host?: string; kind?: string } = {}) => ({ ts: 1, session_id: 's1', project: 'p', agent: 'main', kind: o.kind ?? 'stop', summary: 'x', payload: { a: 1 }, ...(o.host ? { host: o.host } : {}) });

describe('auth_sessions.real_login', () => {
  it('a database from before the column keeps every login it has as a real one; logins added later are not, unless the sign-in makes them', () => {
    const file = path.join(dir, 'codeworks.db');
    const old = new Database(file);
    old.exec('CREATE TABLE auth_sessions (id TEXT PRIMARY KEY, csrf TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL)');
    old.prepare('INSERT INTO auth_sessions (id, csrf, created, expires) VALUES (?,?,?,?)').run('device', 'c', 1, 2);
    old.close();

    const db = openDb(file);
    const real = (id: string) => (db.prepare('SELECT real_login FROM auth_sessions WHERE id = ?').get(id) as { real_login: number }).real_login;
    expect(real('device')).toBe(1);
    db.prepare('INSERT INTO auth_sessions (id, csrf, created, expires) VALUES (?,?,?,?)').run('minted', 'c', 1, 2);
    expect(real('minted')).toBe(0);
    db.close();
    // Opened again (every start): the column is there, so nothing is marked again.
    const again = openDb(file);
    expect((again.prepare('SELECT real_login FROM auth_sessions WHERE id = ?').get('minted') as { real_login: number }).real_login).toBe(0);
    expect((again.prepare('SELECT real_login FROM auth_sessions WHERE id = ?').get('device') as { real_login: number }).real_login).toBe(1);
    again.close();
  });
});

describe('events.host', () => {
  it('a database made before the column existed gets it, keeps its rows, and stores and returns each event\'s box', () => {
    const file = path.join(dir, 'codeworks.db');
    const old = new Database(file);
    old.exec(`CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, session_id TEXT NOT NULL DEFAULT '',
      project TEXT NOT NULL DEFAULT '', agent TEXT NOT NULL DEFAULT 'main', kind TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL DEFAULT '{}')`);
    old.prepare("INSERT INTO events (ts, session_id, kind) VALUES (1, 'old', 'prompt')").run();
    old.close();

    const db = openDb(file);
    const cols = (db.prepare('PRAGMA table_info(events)').all() as Array<{ name: string; notnull: number }>);
    expect(cols.find((c) => c.name === 'host')).toMatchObject({ notnull: 0 });
    const store = new EventStore(db);
    const a = store.add(ev({ host: 'lamp2' }));
    store.add(ev());
    const rows = store.query();
    expect(rows.map((r) => [r.session_id, r.host])).toEqual([['old', undefined], ['s1', 'lamp2'], ['s1', undefined]]);
    expect('host' in rows[0]).toBe(false); // This server's own events carry no host, as everywhere else
    expect(rows[1]).toEqual({ ...ev({ host: 'lamp2' }), id: a.id });
    db.close();
    // Opening it again changes nothing (the column is added once).
    const again = openDb(file);
    expect(new EventStore(again).query({ session: 's1' }).map((r) => r.host)).toEqual(['lamp2', undefined]);
    again.close();
  });
});
