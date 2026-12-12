import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { openDb, EventStore, KV } from '../src/lib/db.js';
import { Auth, COOKIE } from '../src/lib/auth.js';
import { Bus } from '../src/lib/bus.js';
import { Tmux } from '../src/services/tmux.js';
import { SettingsStore } from '../src/services/settings.js';
import { Sessions } from '../src/services/sessions.js';
import { buildApp } from '../src/app.js';
import boardRoutes from '../src/routes/boards.js';
import * as history from '../src/lib/boardHistory.js';
import type { Ctx } from '../src/ctx.js';

const HOUR = 3_600_000, DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 9, 10, 18, 0, 0);
const scene = (n = 1) => ({ type: 'excalidraw', version: 2, source: 't', elements: Array.from({ length: n }, (_, i) => ({ id: `e${i}`, type: 'rectangle' })), appState: {}, files: {} });
const text = (n: number) => JSON.stringify(scene(n), null, 2);
const sha1 = (s: string | Buffer) => crypto.createHash('sha1').update(s).digest('hex');

let tmp: string;
const newProject = (label: string) => { const p = fs.mkdtempSync(path.join(tmp, `${label}-`)); return fs.realpathSync(p); };
const histDir = (p: string, name: string) => path.join(p, '.codeworks', 'board-history', name);

beforeAll(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cwhist-')); });
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

describe('boardHistory lib', () => {
  it('records, lists newest first, reads back, and dedupes against the newest version', () => {
    const p = newProject('basic');
    const a = history.record(p, 'Plan', text(1), NOW);
    const b = history.record(p, 'Plan', text(2), NOW + 1000);
    expect(a).toMatch(/^20261010T180000000Z-[0-9a-f]{8}$/);
    expect(history.record(p, 'Plan', text(2), NOW + 2000)).toBeNull(); // identical to newest
    const c = history.record(p, 'Plan', text(1), NOW + 3000); // same as an older one, but not the newest: kept
    expect(c).not.toBeNull();
    const v = history.list(p, 'Plan');
    expect(v.map((x) => x.id)).toEqual([c, b, a]);
    expect(v[0]).toEqual({ id: c, ts: NOW + 3000, bytes: Buffer.byteLength(text(1)), elements: 1, hash: sha1(text(1)) });
    expect(v[1].elements).toBe(2);
    const r = history.read(p, 'Plan', b!);
    expect(r.content.toString()).toBe(text(2));
    expect(r.hash).toBe(sha1(text(2)));
    // Stored outside docs/design, nothing left behind.
    expect(fs.readdirSync(histDir(p, 'Plan')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(fs.existsSync(path.join(p, 'docs'))).toBe(false);
  });

  it('listAsync gives the same list as list(), including files the server has not read yet (after a restart)', async () => {
    const p = newProject('async');
    for (let n = 1; n <= 4; n++) history.record(p, 'b', text(n), NOW + n * 1000);
    const sync = history.list(p, 'b');
    expect(await history.listAsync(p, 'b')).toEqual(sync);
    // A version written by an earlier server (not in this process's cache) is read and counted too.
    const id = '20260101T000000000Z-' + sha1(text(9)).slice(0, 8);
    fs.writeFileSync(path.join(histDir(p, 'b'), id + '.excalidraw'), text(9));
    const all = await history.listAsync(p, 'b');
    expect(all).toHaveLength(5);
    expect(all.at(-1)).toMatchObject({ id, elements: 9, hash: sha1(text(9)) });
    expect(await history.listAsync(p, 'nothing')).toEqual([]);
  });

  it('keeps ids in order when the clock steps back or repeats', () => {
    const p = newProject('clock');
    const a = history.record(p, 'b', text(1), NOW);
    const b = history.record(p, 'b', text(2), NOW - 5000);
    expect(history.list(p, 'b').map((x) => x.id)).toEqual([b, a]);
  });

  it('counts only non-deleted elements and tolerates non-JSON content', () => {
    const p = newProject('count');
    history.record(p, 'b', JSON.stringify({ elements: [{ id: 'a' }, { id: 'b', isDeleted: true }] }), NOW);
    expect(history.list(p, 'b')[0].elements).toBe(1);
    history.record(p, 'b', 'not json {', NOW + 1);
    expect(history.list(p, 'b')[0].elements).toBeNull();
  });

  it('rejects bad names and ids, 404s a missing version, and lists nothing for a board with no history', () => {
    const p = newProject('bad');
    for (const n of ['../x', 'a/b', '.codeworks', '', 'a.b']) expect(() => history.record(p, n, 'x', NOW)).toThrow(/Invalid board name/);
    expect(history.list(p, 'never')).toEqual([]);
    history.record(p, 'b', text(1), NOW);
    expect(() => history.read(p, 'b', '../../../etc/passwd')).toThrow(/Invalid version id/);
    expect(() => history.read(p, 'b', '20200101T000000000Z-deadbeef')).toThrow(/No such version/);
  });

  it('refuses a symlinked .codeworks, board-history or board folder', () => {
    const outside = fs.mkdtempSync(path.join(tmp, 'outside-'));
    const p1 = newProject('link1');
    fs.symlinkSync(outside, path.join(p1, '.codeworks'));
    expect(() => history.record(p1, 'b', text(1), NOW)).toThrow(/symlink/);
    expect(() => history.list(p1, 'b')).toThrow(/symlink/);
    const p2 = newProject('link2');
    fs.mkdirSync(path.join(p2, '.codeworks'));
    fs.symlinkSync(outside, path.join(p2, '.codeworks', 'board-history'));
    expect(() => history.record(p2, 'b', text(1), NOW)).toThrow(/symlink/);
    const p3 = newProject('link3');
    fs.mkdirSync(path.join(p3, '.codeworks', 'board-history'), { recursive: true });
    fs.symlinkSync(outside, histDir(p3, 'b'));
    expect(() => history.record(p3, 'b', text(1), NOW)).toThrow(/symlink/);
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it('renames history with the board, merging into existing history', () => {
    const p = newProject('rename');
    const a = history.record(p, 'old', text(1), NOW);
    history.renameHistory(p, 'old', 'new');
    expect(fs.existsSync(histDir(p, 'old'))).toBe(false);
    expect(history.list(p, 'new').map((x) => x.id)).toEqual([a]);
    const b = history.record(p, 'other', text(2), NOW + 1000);
    history.renameHistory(p, 'other', 'new');
    expect(history.list(p, 'new').map((x) => x.id)).toEqual([b, a]);
    history.renameHistory(p, 'missing', 'x'); // no history: no-op
    history.deleteHistory(p, 'new');
    expect(history.list(p, 'new')).toEqual([]);
    expect(fs.existsSync(path.join(p, '.codeworks', 'board-history'))).toBe(true);
  });
});

describe('prune rules', () => {
  const v = (ageMs: number, tag = '') => ({ id: `${ageMs}${tag}`, ts: NOW - ageMs });

  it('keeps everything from the last 24h', () => {
    const vs = Array.from({ length: 100 }, (_, i) => v(i * 60_000));
    expect(history.planPrune(vs, NOW)).toEqual([]);
  });

  it('keeps one per hour from 1 to 7 days, the newest in each hour', () => {
    const base = 2 * DAY;
    const vs = [v(0), v(base + 10 * 60_000), v(base + 20 * 60_000), v(base + 30 * 60_000), v(base + HOUR + 30 * 60_000)];
    const hourOf = (x: { ts: number }) => Math.floor(x.ts / HOUR);
    const drop = history.planPrune(vs, NOW);
    const kept = vs.filter((x) => !drop.includes(x.id));
    expect(new Set(kept.slice(1).map(hourOf)).size).toBe(kept.length - 1);
    expect(kept[0].id).toBe('0');
    expect(kept.length).toBeLessThan(vs.length);
  });

  it('keeps one per day from 7 to 90 days and drops anything older', () => {
    const vs = [v(0), v(10 * DAY), v(10 * DAY + 60_000), v(10 * DAY + 2 * HOUR), v(30 * DAY), v(91 * DAY), v(400 * DAY)];
    const drop = history.planPrune(vs, NOW);
    expect(drop).toContain(String(91 * DAY));
    expect(drop).toContain(String(400 * DAY));
    expect(drop).not.toContain(String(10 * DAY)); // newest of its day survives
    expect(drop).not.toContain(String(30 * DAY));
    const kept = vs.filter((x) => !drop.includes(x.id) && x.ts < NOW - 7 * DAY);
    expect(new Set(kept.map((x) => new Date(x.ts).toDateString())).size).toBe(kept.length);
  });

  it('always keeps the newest version, however old', () => {
    expect(history.planPrune([v(400 * DAY), v(500 * DAY)], NOW)).toEqual([String(500 * DAY)]);
  });

  it('caps at the max by thinning the most crowded versions first', () => {
    // A burst of 20 autosaves a second apart, plus sparse older versions.
    const burst = Array.from({ length: 20 }, (_, i) => v(i * 1000, 'b'));
    const sparse = [v(6 * HOUR), v(12 * HOUR), v(20 * HOUR)];
    const drop = history.planPrune([...burst, ...sparse], NOW, 10);
    expect(drop).toHaveLength(13);
    for (const s of sparse) expect(drop).not.toContain(s.id);
    expect(drop).not.toContain(burst[0].id);
  });

  it('record() prunes on disk, never touching foreign files', () => {
    const p = newProject('prune');
    const d = histDir(p, 'b');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'notes.txt'), 'mine');
    fs.writeFileSync(path.join(d, '20250101T000000000Z-aaaaaaaa.excalidraw'), text(1)); // > 90 days old
    history.record(p, 'b', text(2), NOW);
    expect(fs.readdirSync(d).sort()).toEqual([`${history.list(p, 'b')[0].id}.excalidraw`, 'notes.txt'].sort());
  });
});

describe('board history routes', () => {
  beforeAll(() => { process.env.CW_HISTORY_THROTTLE_MS = '0'; }); // every write keeps a version in these tests
  afterAll(() => { delete process.env.CW_HISTORY_THROTTLE_MS; });
  let root: string, proj: string, app: FastifyInstance, cookie: string, csrf: string;
  const call = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url, payload: payload as object, headers: { cookie: `${COOKIE}=${cookie}`, 'x-csrf-token': csrf } });
  const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
  const versions = async (name: string, project = proj) => (await call('GET', `/api/boards/history?${q({ project, name })}`)).json().versions as Array<{ id: string; elements: number; hash: string }>;

  beforeAll(async () => {
    process.env.LOG_LEVEL = 'silent';
    const dir = fs.mkdtempSync(path.join(tmp, 'routes-'));
    root = path.join(dir, 'projects');
    proj = path.join(root, 'demo');
    fs.mkdirSync(proj, { recursive: true });
    const db = openDb(path.join(dir, 'test.db'));
    const kv = new KV(db);
    const settings = new SettingsStore(kv);
    settings.update({ projectRoots: [root] });
    const bus = new Bus();
    const events = new EventStore(db);
    const tmux = new Tmux();
    const auth = new Auth(db);
    const sessions = new Sessions(events, kv, bus, tmux, settings);
    const ctx: Ctx = { db, events, kv, bus, auth, tmux, sessions, settings, health: { startedAt: 0, hookEvents: 0, lastHookAt: 0, wsClients: 0, termClients: 0, lastError: null }, snapshot: {} };
    const s = auth.createSession();
    cookie = s.id; csrf = s.csrf;
    app = await buildApp(ctx, [boardRoutes]);
  });
  afterAll(async () => { await app.close(); });

  it('rapid autosaves keep one version per throttle window; content someone else wrote is always kept', async () => {
    process.env.CW_HISTORY_THROTTLE_MS = '600000';
    try {
      const c = await call('POST', '/api/boards/create', { project: proj, name: 'rapid', template: 'blank' });
      let hash = c.json().hash as string;
      const scene = (n: number) => ({ type: 'excalidraw', version: 2, elements: Array.from({ length: n }, (_, i) => ({ id: `e${n}-${i}`, type: 'rectangle', x: i, y: 0, width: 10, height: 10, isDeleted: false })), appState: {}, files: {} });
      const before = (await versions('rapid')).length;
      for (let n = 1; n <= 4; n++) hash = (await call('PUT', '/api/boards/write', { project: proj, name: 'rapid', scene: scene(n), baseHash: hash })).json().hash;
      // Four autosaves in a row keep at most one version (without the throttle each one kept the content it replaced).
      expect((await versions('rapid')).length).toBeLessThanOrEqual(before + 1);
      // Claude edits the file directly; the next autosave replaces that content, which must be kept.
      const file = path.join(proj, 'docs', 'design', 'rapid.excalidraw');
      fs.writeFileSync(file, JSON.stringify(scene(7)));
      const cur = (await call('GET', `/api/boards/read?${q({ project: proj, name: 'rapid' })}`)).json().hash;
      await call('PUT', '/api/boards/write', { project: proj, name: 'rapid', scene: scene(8), baseHash: cur });
      expect((await versions('rapid')).some((v) => v.elements === 7)).toBe(true);
    } finally { process.env.CW_HISTORY_THROTTLE_MS = '0'; }
  });

  it('requires login', async () => {
    expect((await app.inject({ method: 'GET', url: `/api/boards/history?${q({ project: proj, name: 'x' })}` })).statusCode).toBe(401);
  });

  it('create records the first version; each write keeps the content it replaces', async () => {
    expect((await call('POST', '/api/boards/create', { project: proj, name: 'flow', template: 'blank' })).statusCode).toBe(200);
    expect(await versions('flow')).toHaveLength(1);
    let base = (await call('GET', `/api/boards/read?${q({ project: proj, name: 'flow' })}`)).json().hash as string;
    for (const n of [1, 2, 3]) {
      const w = await call('PUT', '/api/boards/write', { project: proj, name: 'flow', scene: scene(n), baseHash: base });
      expect(w.statusCode).toBe(200);
      base = w.json().hash;
    }
    // blank (dedup'd with the create record), 1, 2; the current (3) is on disk, not yet in history.
    const v = await versions('flow');
    expect(v.map((x) => x.elements)).toEqual([2, 1, 0]);
    // Re-writing identical content records nothing new.
    await call('PUT', '/api/boards/write', { project: proj, name: 'flow', scene: scene(3), baseHash: base });
    expect(await versions('flow')).toHaveLength(3);
    // A write rejected as a conflict records nothing.
    expect((await call('PUT', '/api/boards/write', { project: proj, name: 'flow', scene: scene(9), baseHash: 'stale' })).statusCode).toBe(409);
    expect(await versions('flow')).toHaveLength(3);
  });

  it('keeps a version written by another process (e.g. a Claude session) when the next write replaces it', async () => {
    fs.writeFileSync(path.join(proj, 'docs', 'design', 'flow.excalidraw'), JSON.stringify(scene(7)));
    await call('PUT', '/api/boards/write', { project: proj, name: 'flow', scene: scene(8) });
    expect((await versions('flow'))[0].elements).toBe(7);
  });

  it('reads one version and restores it round trip, keeping the replaced content', async () => {
    const v = await versions('flow');
    const target = v.find((x) => x.elements === 2)!;
    const one = await call('GET', `/api/boards/history/version?${q({ project: proj, name: 'flow', id: target.id })}`);
    expect(one.statusCode).toBe(200);
    expect(one.json().scene.elements).toHaveLength(2);
    expect(one.json().hash).toBe(target.hash);
    const r = await call('POST', '/api/boards/restore', { project: proj, name: 'flow', id: target.id });
    expect(r.statusCode).toBe(200);
    expect(r.json().hash).toBe(target.hash);
    expect(r.json().scene.elements).toHaveLength(2);
    const cur = (await call('GET', `/api/boards/read?${q({ project: proj, name: 'flow' })}`)).json();
    expect(cur.hash).toBe(target.hash);
    expect(cur.scene.elements).toHaveLength(2);
    expect((await versions('flow'))[0].elements).toBe(8); // what was current before the restore
    expect((await call('POST', '/api/boards/restore', { project: proj, name: 'flow', id: '20200101T000000000Z-deadbeef' })).statusCode).toBe(404);
    expect((await call('POST', '/api/boards/restore', { project: proj, name: 'flow', id: '../x' })).statusCode).toBe(400);
  });

  it('rename moves history; delete keeps it so the board can be restored', async () => {
    const before = (await versions('flow')).length;
    expect((await call('POST', '/api/boards/rename', { project: proj, name: 'flow', to: 'flow2' })).statusCode).toBe(200);
    expect(await versions('flow')).toEqual([]);
    const after = await versions('flow2');
    expect(after.length).toBe(before + 1); // the content at rename time (the restored 2-element board) is kept too
    expect((await call('DELETE', `/api/boards?${q({ project: proj, name: 'flow2' })}`)).statusCode).toBe(200);
    const kept = await versions('flow2');
    expect(kept.length).toBeGreaterThan(0);
    const r = await call('POST', '/api/boards/restore', { project: proj, name: 'flow2', id: kept[0].id });
    expect(r.statusCode).toBe(200);
    expect(fs.existsSync(path.join(proj, 'docs', 'design', 'flow2.excalidraw'))).toBe(true);
  });

  it('refuses a symlinked .codeworks for history and restore; a write still saves the board', async () => {
    const p2 = path.join(root, 'linked');
    const outside = fs.mkdtempSync(path.join(tmp, 'outside-r-'));
    fs.mkdirSync(p2);
    fs.symlinkSync(outside, path.join(p2, '.codeworks'));
    expect((await call('GET', `/api/boards/history?${q({ project: p2, name: 'b' })}`)).statusCode).toBe(400);
    expect((await call('POST', '/api/boards/restore', { project: p2, name: 'b', id: '20200101T000000000Z-deadbeef' })).statusCode).toBe(400);
    expect((await call('PUT', '/api/boards/write', { project: p2, name: 'b', scene: scene(1) })).statusCode).toBe(200);
    expect((await call('PUT', '/api/boards/write', { project: p2, name: 'b', scene: scene(2) })).statusCode).toBe(200);
    // Delete refuses rather than lose the board with no history copy.
    expect((await call('DELETE', `/api/boards?${q({ project: p2, name: 'b' })}`)).statusCode).toBe(400);
    expect(fs.existsSync(path.join(p2, 'docs', 'design', 'b.excalidraw'))).toBe(true);
    expect(fs.readdirSync(outside)).toEqual([]);
  });
});
