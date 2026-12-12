import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { openDb, EventStore, KV } from '../src/lib/db.js';
import { Auth, COOKIE } from '../src/lib/auth.js';
import { Bus } from '../src/lib/bus.js';
import { Tmux } from '../src/services/tmux.js';
import { SettingsStore } from '../src/services/settings.js';
import { Sessions } from '../src/services/sessions.js';
import { buildApp } from '../src/app.js';
import boardRoutes from '../src/routes/boards.js';
import { TEMPLATES } from '../src/lib/boardTemplates.js';
import type { Ctx } from '../src/ctx.js';

let tmp: string, root: string, proj: string, app: FastifyInstance, cookie: string, csrf: string;
const scene = (n = 1) => ({ type: 'excalidraw', version: 2, source: 't', elements: Array.from({ length: n }, (_, i) => ({ id: `e${i}`, type: 'rectangle' })), appState: {}, files: {} });

const call = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, payload: payload as object, headers: { cookie: `${COOKIE}=${cookie}`, 'x-csrf-token': csrf } });
const put = (body: object) => call('PUT', '/api/boards/write', { project: proj, ...body });

beforeAll(async () => {
  process.env.LOG_LEVEL = 'silent';
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cwboards-'));
  root = path.join(tmp, 'projects');
  proj = path.join(root, 'demo');
  fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(path.join(tmp, 'outside'));
  const db = openDb(path.join(tmp, 'test.db'));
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
afterAll(async () => { await app.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

describe('boards routes', () => {
  it('requires login', async () => {
    const r = await app.inject({ method: 'GET', url: `/api/boards?project=${encodeURIComponent(proj)}` });
    expect(r.statusCode).toBe(401);
  });

  it('rejects bad names and path traversal', async () => {
    for (const name of ['../evil', 'a/b', '..', '.hidden', '', 'x'.repeat(62), 'a\\b', 'a.b', '-lead', 'a\0b']) {
      const r = await put({ name, scene: scene() });
      expect(r.statusCode, JSON.stringify(name)).toBe(400);
    }
    expect((await call('GET', `/api/boards/read?project=${encodeURIComponent(proj)}&name=${encodeURIComponent('../../etc/passwd')}`)).statusCode).toBe(400);
    expect((await call('DELETE', `/api/boards?project=${encodeURIComponent(proj)}&name=${encodeURIComponent('../x')}`)).statusCode).toBe(400);
    expect((await call('POST', '/api/boards/png', { project: proj, name: '../x', png: 'AAAA' })).statusCode).toBe(400);
    expect(fs.existsSync(path.join(proj, 'evil.excalidraw'))).toBe(false);
  });

  it('rejects projects outside the roots and relative paths', async () => {
    expect((await call('GET', `/api/boards?project=${encodeURIComponent(path.join(tmp, 'outside'))}`)).statusCode).toBe(400);
    expect((await call('GET', `/api/boards?project=${encodeURIComponent('/etc')}`)).statusCode).toBe(400);
    expect((await call('GET', '/api/boards?project=demo')).statusCode).toBe(400);
    expect((await call('GET', `/api/boards?project=${encodeURIComponent(proj + '/../../outside')}`)).statusCode).toBe(400);
  });

  it('refuses a docs/design symlink that escapes the project', async () => {
    const p2 = path.join(root, 'linked');
    fs.mkdirSync(path.join(p2, 'docs'), { recursive: true });
    fs.symlinkSync(path.join(tmp, 'outside'), path.join(p2, 'docs', 'design'));
    const r = await call('PUT', '/api/boards/write', { project: p2, name: 'x', scene: scene() });
    expect(r.statusCode).toBe(400);
    expect(fs.readdirSync(path.join(tmp, 'outside'))).toEqual([]);
  });

  it('writes, reads, lists, and leaves no temp files', async () => {
    const w = await put({ name: 'First Board', scene: scene(2) });
    expect(w.statusCode).toBe(200);
    const { hash } = w.json();
    const file = path.join(proj, 'docs', 'design', 'First Board.excalidraw');
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).elements).toHaveLength(2);
    const r = await call('GET', `/api/boards/read?project=${encodeURIComponent(proj)}&name=${encodeURIComponent('First Board')}`);
    expect(r.json().hash).toBe(hash);
    expect(r.json().scene.elements).toHaveLength(2);
    const l = await call('GET', `/api/boards?project=${encodeURIComponent(proj)}`);
    expect(l.json().boards).toEqual([expect.objectContaining({ name: 'First Board', hasPng: false })]);
    expect(fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('write is atomic: rename over the old file, never a partial one', async () => {
    const file = path.join(proj, 'docs', 'design', 'atomic.excalidraw');
    await put({ name: 'atomic', scene: scene(1) });
    const ino1 = fs.statSync(file).ino;
    await put({ name: 'atomic', scene: scene(3) });
    expect(fs.statSync(file).ino).not.toBe(ino1); // new inode = temp file renamed into place
    expect(() => JSON.parse(fs.readFileSync(file, 'utf8'))).not.toThrow();
    // A failing write (invalid scene) leaves the previous content untouched.
    const bad = await put({ name: 'atomic', scene: { nope: true } });
    expect(bad.statusCode).toBe(400);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).elements).toHaveLength(3);
  });

  it('returns 409 with the current scene when baseHash is stale', async () => {
    const a = (await put({ name: 'conflict', scene: scene(1) })).json();
    const ok = await put({ name: 'conflict', scene: scene(2), baseHash: a.hash });
    expect(ok.statusCode).toBe(200);
    const stale = await put({ name: 'conflict', scene: scene(5), baseHash: a.hash });
    expect(stale.statusCode).toBe(409);
    const body = stale.json();
    expect(body.hash).toBe(ok.json().hash);
    expect(body.scene.elements).toHaveLength(2);
    // Disk edit by another process is detected too.
    fs.writeFileSync(path.join(proj, 'docs', 'design', 'conflict.excalidraw'), JSON.stringify(scene(9)));
    expect((await put({ name: 'conflict', scene: scene(1), baseHash: ok.json().hash })).statusCode).toBe(409);
  });

  it('caps scene size at 20 MB', async () => {
    const big = scene(1) as Record<string, unknown>;
    big.files = { blob: 'x'.repeat(21 * 1024 * 1024) };
    const r = await put({ name: 'big', scene: big });
    expect(r.statusCode).toBe(413);
    expect(fs.existsSync(path.join(proj, 'docs', 'design', 'big.excalidraw'))).toBe(false);
  });

  it('stores a PNG next to the board and validates it', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest')]).toString('base64');
    const r = await call('POST', '/api/boards/png', { project: proj, name: 'First Board', png: `data:image/png;base64,${png}` });
    expect(r.statusCode).toBe(200);
    expect(fs.existsSync(path.join(proj, 'docs', 'design', 'First Board.png'))).toBe(true);
    expect((await call('POST', '/api/boards/png', { project: proj, name: 'First Board', png: Buffer.from('not a png').toString('base64') })).statusCode).toBe(400);
    const l = await call('GET', `/api/boards?project=${encodeURIComponent(proj)}`);
    expect(l.json().boards.find((b: { name: string }) => b.name === 'First Board').hasPng).toBe(true);
  });

  it('creates from templates, renames, and deletes', async () => {
    const t = await call('GET', '/api/boards/templates');
    expect(t.json().templates.map((x: { id: string }) => x.id)).toEqual(['blank', 'phone', 'tablet', 'desktop', 'wireframe', 'flowchart', 'sequence', 'architecture', 'dataflow', 'erd', 'sitemap', 'journey', 'mindmap', 'kanban', 'uikit']);
    const c = await call('POST', '/api/boards/create', { project: proj, name: 'wire', template: 'wireframe' });
    expect(c.statusCode).toBe(200);
    expect((await call('POST', '/api/boards/create', { project: proj, name: 'wire', template: 'blank' })).statusCode).toBe(409);
    expect((await call('POST', '/api/boards/rename', { project: proj, name: 'wire', to: 'wire2' })).statusCode).toBe(200);
    expect(fs.existsSync(path.join(proj, 'docs', 'design', 'wire2.excalidraw'))).toBe(true);
    expect((await call('DELETE', `/api/boards?project=${encodeURIComponent(proj)}&name=wire2`)).statusCode).toBe(200);
    expect((await call('DELETE', `/api/boards?project=${encodeURIComponent(proj)}&name=wire2`)).statusCode).toBe(404);
  });
});

describe('templates', () => {
  it('produce valid, internally consistent elements', () => {
    for (const t of TEMPLATES) {
      const s = t.scene();
      const ids = new Set(s.elements.map((e) => e.id));
      expect(ids.size).toBe(s.elements.length);
      for (const e of s.elements) {
        expect(typeof e.seed).toBe('number');
        expect(typeof e.versionNonce).toBe('number');
        if (e.containerId) expect(ids.has(e.containerId as string)).toBe(true);
        for (const b of (e.boundElements as Array<{ id: string }> | null) ?? []) expect(ids.has(b.id)).toBe(true);
      }
    }
    expect(TEMPLATES.find((t) => t.id === 'wireframe')!.scene().elements.length).toBeGreaterThan(15);
  });
});
