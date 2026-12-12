import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { folderMates, matesOfSession, samePlace, workPlace, MATE_WINDOW_MS, MAX_MATE_FILES } from '../src/services/folderMates.js';
import { scanRootsOf } from '../src/services/projects.js';
import { makeCtx, type TestCtx } from './testctx.js';

// The feature "Warn when two sessions work in one folder": which other sessions run in a folder, and the files each
// changed in the last hour, from CodeWorks' own events.

let t: TestCtx;
let app: FastifyInstance;
let tmp: string;
let root: string;
let shop: string;
let other: string;
let loose: string;
const NOW = Date.now();

const get = (url: string, cookie = true) => app.inject({ method: 'GET', url, headers: cookie ? { cookie: t.cookie } : {} });
const ev = (id: string, kind: string, payload: Record<string, unknown>, o: { ts?: number; host?: string } = {}) =>
  t.ctx.sessions.ingest({ ts: o.ts ?? NOW - 60_000, session_id: id, project: 'x', agent: 'main', kind, summary: kind, payload, ...(o.host ? { host: o.host } : {}) });
const start = (id: string, cwd: string, host?: string) => ev(id, 'session_start', { cwd }, { host, ts: NOW - 50 * 60_000 });
const edit = (id: string, file: string, ago: number, tool = 'Edit', host?: string) =>
  ev(id, 'post_tool_use', { tool_name: tool, tool_input: tool === 'NotebookEdit' ? { notebook_path: file } : { file_path: file } }, { ts: NOW - ago, host });
const roots = () => scanRootsOf(t.ctx.settings.get());
const mates = (cwd: string, host?: string, except?: string[]) =>
  folderMates({ db: t.ctx.db, sessions: t.ctx.sessions.list(), roots: roots(), cwd, host, except, now: NOW }).mates;

beforeAll(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwmates-')));
  root = path.join(tmp, 'projects');
  shop = path.join(root, 'shop');
  other = path.join(root, 'other');
  loose = path.join(tmp, 'loose');
  for (const d of [path.join(shop, 'web'), other, path.join(loose, 'inner')]) fs.mkdirSync(d, { recursive: true });
  t = makeCtx([root]);
  app = await buildApp(t.ctx);
  // shop: A at the project's own folder, B in a folder inside it (one repo), E ended there.
  start('A', shop);
  start('B', path.join(shop, 'web'));
  start('E', shop); ev('E', 'session_end', {}, { ts: NOW - 40 * 60_000 });
  // another project, and a folder that isn't a project (with a session in a folder inside it)
  start('O', other);
  start('L', loose);
  start('LI', path.join(loose, 'inner'));
  // boxes: the same path as shop on box "pi", a session in a folder inside it on "pi", and one on box "nas"
  start('P1', shop, 'pi');
  start('P2', path.join(shop, 'web'), 'pi');
  start('N1', shop, 'nas');
  // A's edits: two in the hour (one twice), one Read (not a change), one older than the hour
  edit('A', path.join(shop, 'server/a.ts'), 30 * 60_000);
  edit('A', path.join(shop, 'server/a.ts'), 5 * 60_000);
  edit('A', path.join(shop, 'README.md'), 10 * 60_000, 'Write');
  ev('A', 'post_tool_use', { tool_name: 'Read', tool_input: { file_path: path.join(shop, 'read-only.ts') } }, { ts: NOW - 60_000 });
  edit('A', path.join(shop, 'old.ts'), MATE_WINDOW_MS + 60_000);
  // B's: a notebook, a file A changed too, and a file outside the project
  edit('B', path.join(shop, 'nb.ipynb'), 20 * 60_000, 'NotebookEdit');
  edit('B', path.join(shop, 'README.md'), 3 * 60_000, 'MultiEdit');
  edit('B', '/etc/hosts-copy', 2 * 60_000, 'Write');
  edit('P1', '/srv/x.ts', 60_000, 'Edit', 'pi');
});
afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

describe('which sessions share a folder', () => {
  it('counts a project and a folder inside it as one place, and leaves out other projects, ended sessions and except', () => {
    expect(mates(shop).map((m) => m.id).sort()).toEqual(['A', 'B']);
    expect(mates(path.join(shop, 'web')).map((m) => m.id).sort()).toEqual(['A', 'B']);
    expect(mates(shop, undefined, ['A']).map((m) => m.id)).toEqual(['B']);
    expect(mates(other).map((m) => m.id)).toEqual(['O']);
  });
  it('outside every project, only the folder itself counts (not a folder inside it)', () => {
    expect(mates(loose).map((m) => m.id)).toEqual(['L']);
    expect(mates(path.join(loose, 'inner')).map((m) => m.id)).toEqual(['LI']);
    expect(mates(path.join(tmp, 'nowhere'))).toEqual([]);
  });
  it('never counts a session on another box as the same folder as one on this server, or on a third box', () => {
    expect(mates(shop).some((m) => m.host)).toBe(false);
    expect(mates(shop, 'pi').map((m) => m.id).sort()).toEqual(['P1', 'P2']);
    expect(mates(shop, 'nas').map((m) => m.id)).toEqual(['N1']);
    expect(mates(path.join(shop, 'web'), 'pi').map((m) => m.id).sort()).toEqual(['P1', 'P2']);
    expect(mates('/elsewhere', 'pi')).toEqual([]);
  });
  it('samePlace compares the box first', () => {
    const r = roots();
    expect(samePlace(workPlace(shop, undefined, r)!, workPlace(path.join(shop, 'web'), undefined, r)!)).toBe(true);
    expect(samePlace(workPlace(shop, undefined, r)!, workPlace(shop, 'pi', r)!)).toBe(false);
    expect(workPlace('relative/path', undefined, r)).toBeNull();
  });
});

describe('the files each changed in the last hour', () => {
  it('lists edit-tool changes newest first, once each, inside the hour only, shown inside the folder', () => {
    const a = mates(shop).find((m) => m.id === 'A')!;
    expect(a.files.map((f) => f.shown)).toEqual(['server/a.ts', 'README.md']);
    expect(a.files[0].at).toBe(NOW - 5 * 60_000);
    expect(a.fileCount).toBe(2);
    const b = mates(shop).find((m) => m.id === 'B')!;
    expect(b.files.map((f) => f.shown)).toEqual(['/etc/hosts-copy', 'README.md', 'nb.ipynb']);
    expect(b).toMatchObject({ status: 'idle', outside: true });
  });
  it('caps a long list and still says how many there were', () => {
    for (let i = 0; i < MAX_MATE_FILES + 5; i++) edit('O', path.join(other, `f${i}.ts`), 1000 + i);
    const o = mates(other)[0];
    expect(o.files).toHaveLength(MAX_MATE_FILES);
    expect(o.fileCount).toBe(MAX_MATE_FILES + 5);
  });
  it("marks the files both the session and another changed (the worksheet's note)", () => {
    const v = t.ctx.sessions.get('B')!;
    const r = matesOfSession({ db: t.ctx.db, sessions: t.ctx.sessions.list(), roots: roots(), v, now: NOW });
    expect(r.mates.map((m) => m.id)).toEqual(['A']);
    expect(r.mine.map((f) => f.shown)).toEqual(['/etc/hosts-copy', 'README.md', 'nb.ipynb']);
    expect(r.both).toEqual([path.join(shop, 'README.md')]);
    const alone = matesOfSession({ db: t.ctx.db, sessions: t.ctx.sessions.list(), roots: roots(), v: t.ctx.sessions.get('O')!, now: NOW });
    expect(alone).toEqual({ mates: [], mine: [], mineCount: 0, both: [] });
  });
});

describe('the routes', () => {
  it('need a login', async () => {
    expect((await get(`/api/sessions-in-folder?folder=${encodeURIComponent(shop)}`, false)).statusCode).toBe(401);
    expect((await get('/api/sessions/A/mates', false)).statusCode).toBe(401);
  });
  it('GET /api/sessions-in-folder: the others in a folder, on this server or a box', async () => {
    const r = await get(`/api/sessions-in-folder?folder=${encodeURIComponent(shop)}&except=A`);
    expect(r.statusCode).toBe(200);
    expect(r.json().mates.map((m: { id: string }) => m.id)).toEqual(['B']);
    const box = (await get(`/api/sessions-in-folder?folder=${encodeURIComponent(shop)}&box=pi`)).json();
    expect(box.mates.map((m: { id: string }) => m.id).sort()).toEqual(['P1', 'P2']);
    const local = (await get(`/api/sessions-in-folder?folder=${encodeURIComponent(shop)}&box=local`)).json();
    expect(local.mates.map((m: { id: string }) => m.id).sort()).toEqual(['A', 'B']);
    expect((await get('/api/sessions-in-folder?folder=relative')).statusCode).toBe(400);
    expect((await get('/api/sessions-in-folder')).statusCode).toBe(400);
  });
  it('GET /api/sessions/:id/mates: the note for one session', async () => {
    const r = (await get('/api/sessions/A/mates')).json();
    expect(r.mates.map((m: { id: string }) => m.id)).toEqual(['B']);
    expect(r.both).toEqual([path.join(shop, 'README.md')]);
    expect((await get('/api/sessions/nope/mates')).statusCode).toBe(404);
  });
});
