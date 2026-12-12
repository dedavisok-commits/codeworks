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
import diagramRoutes, { MAX_DIAGRAM_BYTES } from '../src/routes/diagrams.js';
import { startDiagramWatcher } from '../src/services/diagramWatcher.js';
import { TEMPLATES, diagramKindOf, DIAGRAM_NAME_RE } from '../src/lib/diagramTemplates.js';
import type { Ctx } from '../src/ctx.js';

let tmp: string, root: string, proj: string, app: FastifyInstance, cookie: string, csrf: string, ctx: Ctx;
const enc = encodeURIComponent;
const layout = (ids: string[] = ['A', 'B']) => ({ version: 1, nodes: Object.fromEntries(ids.map((id, i) => [id, { x: i * 10, y: i * 20 }])) });

const call = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, payload: payload as object, headers: { cookie: `${COOKIE}=${cookie}`, 'x-csrf-token': csrf } });
const put = (body: object) => call('PUT', '/api/diagrams/write', { project: proj, ...body });
const create = (body: object) => call('POST', '/api/diagrams/create', { project: proj, ...body });
const read = (name: string) => call('GET', `/api/diagrams/read?project=${enc(proj)}&name=${enc(name)}`);
const dirOf = (p = proj) => path.join(p, 'docs', 'diagrams');

beforeAll(async () => {
  process.env.LOG_LEVEL = 'silent';
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cwdiagrams-'));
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
  ctx = { db, events, kv, bus, auth, tmux, sessions, settings, health: { startedAt: 0, hookEvents: 0, lastHookAt: 0, wsClients: 0, termClients: 0, lastError: null }, snapshot: {} };
  const s = auth.createSession();
  cookie = s.id; csrf = s.csrf;
  app = await buildApp(ctx, [diagramRoutes]);
});
afterAll(async () => { await app.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

describe('diagram kinds and templates', () => {
  it('diagramKindOf reads the first real statement', () => {
    expect(diagramKindOf('graph TD\n A-->B')).toBe('flowchart');
    expect(diagramKindOf('flowchart LR')).toBe('flowchart');
    expect(diagramKindOf('\n\n%% a note\n  stateDiagram\n')).toBe('state');
    expect(diagramKindOf('stateDiagram-v2\n')).toBe('state');
    expect(diagramKindOf('erDiagram\n')).toBe('er');
    expect(diagramKindOf('sequenceDiagram\n')).toBe('sequence');
    expect(diagramKindOf('gantt\n')).toBe('other');
    expect(diagramKindOf('')).toBe('other');
    expect(diagramKindOf('%% only a comment\n')).toBe('other');
    expect(diagramKindOf('%% Screen flow: x\nflowchart LR\n A-->B')).toBe('screenflow');
    expect(diagramKindOf('%% Screen flow\nerDiagram')).toBe('er');
    expect(diagramKindOf('---\ntitle: Hi\n---\nerDiagram\n')).toBe('er');
    expect(diagramKindOf('%%{init: {"theme": "dark"}}%%\nsequenceDiagram')).toBe('sequence');
    expect(diagramKindOf('%%{init: {\n"theme": "dark"\n}}%%\ngraph TD')).toBe('flowchart');
    expect(diagramKindOf('\uFEFFgraph TD')).toBe('flowchart');
  });

  it('every template matches its kind, has a valid shape and uses only simple syntax', () => {
    expect(TEMPLATES.map((t) => t.id)).toEqual(['blank', 'flowchart', 'screen-flow', 'database', 'sequence', 'state']);
    for (const t of TEMPLATES) {
      expect(diagramKindOf(t.text), t.id).toBe(t.kind);
      expect(t.description.length, t.id).toBeGreaterThan(10);
      expect(t.text.endsWith('\n'), t.id).toBe(true);
      expect(t.text, t.id).not.toMatch(/subgraph|classDef|style /);
    }
    expect(TEMPLATES.find((t) => t.id === 'screen-flow')!.text.split('\n')[0]).toBe('%% Screen flow: each box is a screen, each arrow is what the user does to get to the next one');
  });

  it('name rule', () => {
    expect(DIAGRAM_NAME_RE.test('Sign in 2')).toBe(true);
    expect(DIAGRAM_NAME_RE.test('a/b')).toBe(false);
  });
});

describe('diagram routes', () => {
  it('requires login', async () => {
    const r = await app.inject({ method: 'GET', url: `/api/diagrams?project=${enc(proj)}` });
    expect(r.statusCode).toBe(401);
  });

  it('lists the templates', async () => {
    const r = await call('GET', '/api/diagrams/templates');
    expect(r.statusCode).toBe(200);
    expect(r.json().templates).toEqual(TEMPLATES.map((t) => ({ id: t.id, kind: t.kind, name: t.name, description: t.description, text: t.text })));
  });

  it('rejects bad names and path traversal', async () => {
    for (const name of ['../evil', 'a/b', '..', '.hidden', '', 'x'.repeat(62), 'a\\b', 'a.b', '-lead', 'a\0b', 5, null]) {
      const r = await put({ name, text: 'graph TD' });
      expect(r.statusCode, JSON.stringify(name)).toBe(400);
    }
    expect((await read('../../etc/passwd')).statusCode).toBe(400);
    expect((await call('DELETE', `/api/diagrams?project=${enc(proj)}&name=${enc('../x')}`)).statusCode).toBe(400);
    expect((await create({ name: '../x' })).statusCode).toBe(400);
    expect((await call('POST', '/api/diagrams/rename', { project: proj, name: 'ok', to: '../x' })).statusCode).toBe(400);
    expect(fs.existsSync(path.join(proj, 'evil.mmd'))).toBe(false);
  });

  it('rejects projects outside the roots and relative paths', async () => {
    expect((await call('GET', `/api/diagrams?project=${enc(path.join(tmp, 'outside'))}`)).statusCode).toBe(400);
    expect((await call('GET', `/api/diagrams?project=${enc('/etc')}`)).statusCode).toBe(400);
    expect((await call('GET', '/api/diagrams?project=demo')).statusCode).toBe(400);
    expect((await call('GET', '/api/diagrams')).statusCode).toBe(400);
    expect((await call('GET', `/api/diagrams?project=${enc(proj + '/../../outside')}`)).statusCode).toBe(400);
  });

  it('refuses a docs/diagrams symlink that escapes the project', async () => {
    const p2 = path.join(root, 'linked');
    fs.mkdirSync(path.join(p2, 'docs'), { recursive: true });
    fs.symlinkSync(path.join(tmp, 'outside'), path.join(p2, 'docs', 'diagrams'));
    expect((await call('PUT', '/api/diagrams/write', { project: p2, name: 'x', text: 'graph TD' })).statusCode).toBe(400);
    expect((await call('POST', '/api/diagrams/create', { project: p2, name: 'x' })).statusCode).toBe(400);
    expect((await call('GET', `/api/diagrams?project=${enc(p2)}`)).statusCode).toBe(400);
    expect(fs.readdirSync(path.join(tmp, 'outside'))).toEqual([]);
  });

  it('refuses a docs symlink that escapes the project, even when docs/diagrams does not exist yet', async () => {
    const p3 = path.join(root, 'linkeddocs');
    fs.mkdirSync(p3);
    fs.symlinkSync(path.join(tmp, 'outside'), path.join(p3, 'docs'));
    expect((await call('POST', '/api/diagrams/create', { project: p3, name: 'x' })).statusCode).toBe(400);
    expect(fs.readdirSync(path.join(tmp, 'outside'))).toEqual([]);
  });

  it('creates from a template, reads, lists with kinds, and leaves no temp files', async () => {
    const c = await create({ name: 'Login', template: 'flowchart' });
    expect(c.statusCode).toBe(200);
    const tpl = TEMPLATES.find((t) => t.id === 'flowchart')!;
    expect(c.json()).toMatchObject({ ok: true, name: 'Login', path: 'docs/diagrams/Login.mmd', text: tpl.text });
    expect(fs.readFileSync(path.join(dirOf(), 'Login.mmd'), 'utf8')).toBe(tpl.text);
    const r = await read('Login');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ name: 'Login', path: 'docs/diagrams/Login.mmd', text: tpl.text, hash: c.json().hash, layout: null });
    expect(typeof r.json().mtime).toBe('number');
    // default template is the blank flowchart
    expect((await create({ name: 'Empty' })).json().text).toBe('flowchart TD\n');
    // every other template, each listed with its own kind
    for (const t of TEMPLATES.filter((x) => x.id !== 'flowchart' && x.id !== 'blank')) expect((await create({ name: `t-${t.id}`, template: t.id })).statusCode).toBe(200);
    const l = (await call('GET', `/api/diagrams?project=${enc(proj)}`)).json().diagrams as Array<{ name: string; kind: string; path: string; size: number; mtime: number }>;
    expect(l.find((d) => d.name === 'Login')).toMatchObject({ kind: 'flowchart', path: 'docs/diagrams/Login.mmd', size: Buffer.byteLength(tpl.text) });
    expect(l.find((d) => d.name === 't-database')!.kind).toBe('er');
    expect(l.find((d) => d.name === 't-screen-flow')!.kind).toBe('screenflow');
    expect(l.find((d) => d.name === 't-sequence')!.kind).toBe('sequence');
    expect(l.find((d) => d.name === 't-state')!.kind).toBe('state');
    const mt = l.map((d) => d.mtime);
    expect(mt).toEqual([...mt].sort((a, b) => b - a));
    expect(fs.readdirSync(dirOf()).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('create: text wins over template, unknown template is 400, existing name is 409', async () => {
    const c = await create({ name: 'Mine', template: 'state', text: 'graph LR\n    A --> B\n' });
    expect(c.json().text).toBe('graph LR\n    A --> B\n');
    expect((await create({ name: 'Bad', template: 'nope' })).statusCode).toBe(400);
    const dup = await create({ name: 'Mine' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error).toMatch(/already exists/);
    expect(fs.readFileSync(path.join(dirOf(), 'Mine.mmd'), 'utf8')).toBe('graph LR\n    A --> B\n');
    expect((await create({ name: 'Big', text: 'x'.repeat(MAX_DIAGRAM_BYTES + 1) })).statusCode).toBe(413);
    expect((await create({ name: 'Num', text: 5 })).statusCode).toBe(400);
  });

  it('write: saves text and layout, returns hash and mtime', async () => {
    await create({ name: 'W' });
    const w = await put({ name: 'W', text: 'flowchart TD\n    A --> B\n', layout: layout() });
    expect(w.statusCode).toBe(200);
    expect(w.json().ok).toBe(true);
    expect(typeof w.json().mtime).toBe('number');
    const r = (await read('W')).json();
    expect(r.hash).toBe(w.json().hash);
    expect(r.text).toBe('flowchart TD\n    A --> B\n');
    expect(r.layout).toEqual(layout());
    // layout alone, no hash needed, text untouched
    const w2 = await put({ name: 'W', layout: layout(['A']) });
    expect(w2.statusCode).toBe(200);
    expect(w2.json().hash).toBe(w.json().hash);
    expect((await read('W')).json().layout).toEqual(layout(['A']));
    expect(fs.readFileSync(path.join(dirOf(), 'W.mmd'), 'utf8')).toBe('flowchart TD\n    A --> B\n');
    // nothing to write
    expect((await put({ name: 'W' })).statusCode).toBe(400);
    // layout for a diagram that does not exist
    expect((await put({ name: 'Ghost', layout: layout() })).statusCode).toBe(404);
    expect(fs.existsSync(path.join(dirOf(), 'Ghost.layout.json'))).toBe(false);
    // text for a new name is fine (creates it)
    expect((await put({ name: 'Fresh', text: 'graph TD\n', baseHash: 'whatever' })).statusCode).toBe(200);
  });

  it('write: 409 when baseHash is stale, nothing written', async () => {
    const c = await create({ name: 'Conf' });
    const base = c.json().hash;
    fs.writeFileSync(path.join(dirOf(), 'Conf.mmd'), 'flowchart TD\n    X --> Y\n');
    const r = await put({ name: 'Conf', text: 'flowchart TD\n    mine\n', baseHash: base });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ error: 'Diagram changed on disk', text: 'flowchart TD\n    X --> Y\n' });
    expect(typeof r.json().hash).toBe('string');
    expect(typeof r.json().mtime).toBe('number');
    expect(fs.readFileSync(path.join(dirOf(), 'Conf.mmd'), 'utf8')).toBe('flowchart TD\n    X --> Y\n');
    // with the current hash it goes through
    const ok = await put({ name: 'Conf', text: 'flowchart TD\n    mine\n', baseHash: r.json().hash });
    expect(ok.statusCode).toBe(200);
    // a write without a baseHash overwrites
    expect((await put({ name: 'Conf', text: 'graph TD\n' })).statusCode).toBe(200);
  });

  it('write: too big is 413, bad layouts are 400', async () => {
    await create({ name: 'G' });
    expect((await put({ name: 'G', text: 'x'.repeat(MAX_DIAGRAM_BYTES + 1) })).statusCode).toBe(413);
    // multi-byte text counts in bytes
    expect((await put({ name: 'G', text: 'é'.repeat(MAX_DIAGRAM_BYTES / 2 + 1) })).statusCode).toBe(413);
    expect((await put({ name: 'G', text: 'x'.repeat(MAX_DIAGRAM_BYTES) })).statusCode).toBe(200);
    const nodes = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`n${i}`, { x: 0, y: 0 }]));
    const bads: unknown[] = [
      null, [], 'x', { nodes: {} }, { version: 2, nodes: {} }, { version: 1 }, { version: 1, nodes: [] },
      { version: 1, nodes: { A: null } }, { version: 1, nodes: { A: { x: 1 } } }, { version: 1, nodes: { A: { x: '1', y: 2 } } },
      { version: 1, nodes: { A: { x: 0, y: 1_000_001 } } },
      { version: 1, nodes: { A: { x: -1_000_001, y: 0 } } }, { version: 1, nodes: { ['i'.repeat(201)]: { x: 0, y: 0 } } },
      { version: 1, nodes: nodes(5001) },
    ];
    for (const l of bads) expect((await put({ name: 'G', layout: l })).statusCode, JSON.stringify(l)?.slice(0, 80)).toBe(400);
    expect((await put({ name: 'G', layout: { version: 1, nodes: nodes(5000) } })).statusCode).toBe(200);
    expect((await put({ name: 'G', layout: { version: 1, nodes: { ['i'.repeat(200)]: { x: -1_000_000, y: 1_000_000 } } } })).statusCode).toBe(200);
    // a layout with extra fields is cleaned down to version and x/y
    await put({ name: 'G', layout: { version: 1, nodes: { A: { x: 1, y: 2, evil: true } }, extra: 1 } });
    expect((await read('G')).json().layout).toEqual({ version: 1, nodes: { A: { x: 1, y: 2 } } });
    // Fastify's JSON parser itself refuses a "__proto__" key, so it never reaches the route
    const raw = await app.inject({
      method: 'PUT', url: '/api/diagrams/write',
      headers: { cookie: `${COOKIE}=${cookie}`, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      payload: `{"project":${JSON.stringify(proj)},"name":"G","layout":{"version":1,"nodes":{"__proto__":{"x":1,"y":2}}}}`,
    });
    expect(raw.statusCode).toBe(400);
    expect((await read('G')).json().layout).toEqual({ version: 1, nodes: { A: { x: 1, y: 2 } } });
  });

  it('read: an invalid layout file reads as null; a missing diagram is 404; a symlinked file is refused', async () => {
    await create({ name: 'L' });
    fs.writeFileSync(path.join(dirOf(), 'L.layout.json'), '{not json');
    expect((await read('L')).json().layout).toBeNull();
    fs.writeFileSync(path.join(dirOf(), 'L.layout.json'), JSON.stringify({ version: 1, nodes: { A: { x: 'no', y: 1 } } }));
    expect((await read('L')).json().layout).toBeNull();
    expect((await read('Nothing here')).statusCode).toBe(404);
    // a symlink in docs/diagrams pointing at a file outside the project
    const secret = path.join(tmp, 'outside', 'secret.txt');
    fs.writeFileSync(secret, 'top secret');
    fs.symlinkSync(secret, path.join(dirOf(), 'Link.mmd'));
    const r = await read('Link');
    expect(r.statusCode).toBe(422);
    expect(r.body).not.toContain('top secret');
    expect((await put({ name: 'Link', text: 'graph TD\n', baseHash: 'x' })).statusCode).toBe(422);
    const list = (await call('GET', `/api/diagrams?project=${enc(proj)}`)).json().diagrams as Array<{ name: string }>;
    expect(list.find((d) => d.name === 'Link')).toBeUndefined();
    expect((await call('POST', '/api/diagrams/rename', { project: proj, name: 'Link', to: 'Moved' })).statusCode).toBe(404);
    expect((await call('DELETE', `/api/diagrams?project=${enc(proj)}&name=Link`)).statusCode).toBe(404);
    expect(fs.readFileSync(secret, 'utf8')).toBe('top secret');
    fs.rmSync(secret);
  });

  it('read: a file over 512 KB on disk is refused, and listed as other', async () => {
    fs.writeFileSync(path.join(dirOf(), 'Huge.mmd'), 'graph TD\n' + 'x'.repeat(MAX_DIAGRAM_BYTES));
    expect((await read('Huge')).statusCode).toBe(422);
    const list = (await call('GET', `/api/diagrams?project=${enc(proj)}`)).json().diagrams as Array<{ name: string; kind: string }>;
    expect(list.find((d) => d.name === 'Huge')!.kind).toBe('other');
    fs.rmSync(path.join(dirOf(), 'Huge.mmd'));
  });

  it('rename moves the text and the layout', async () => {
    await create({ name: 'Old' });
    await put({ name: 'Old', layout: layout() });
    const r = await call('POST', '/api/diagrams/rename', { project: proj, name: 'Old', to: 'New name' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, name: 'New name' });
    expect(fs.existsSync(path.join(dirOf(), 'Old.mmd'))).toBe(false);
    expect(fs.existsSync(path.join(dirOf(), 'Old.layout.json'))).toBe(false);
    const n = (await read('New name')).json();
    expect(n.layout).toEqual(layout());
    expect(n.text).toBe('flowchart TD\n');
    expect((await call('POST', '/api/diagrams/rename', { project: proj, name: 'Old', to: 'x' })).statusCode).toBe(404);
    // a name that exists is a 409 and nothing moves
    await create({ name: 'Taken' });
    const c = await call('POST', '/api/diagrams/rename', { project: proj, name: 'New name', to: 'Taken' });
    expect(c.statusCode).toBe(409);
    expect(fs.existsSync(path.join(dirOf(), 'New name.mmd'))).toBe(true);
    // a case-only change is allowed
    expect((await call('POST', '/api/diagrams/rename', { project: proj, name: 'New name', to: 'NEW NAME' })).statusCode).toBe(200);
  });

  it('rename without a layout does not leave the target name with an old layout', async () => {
    fs.writeFileSync(path.join(dirOf(), 'Stale.layout.json'), JSON.stringify(layout()));
    await create({ name: 'NoLayout' });
    expect((await call('POST', '/api/diagrams/rename', { project: proj, name: 'NoLayout', to: 'Stale' })).statusCode).toBe(200);
    expect((await read('Stale')).json().layout).toBeNull();
  });

  it('delete moves the text and the layout into the private trash', async () => {
    await create({ name: 'Doomed', text: 'graph TD\n    A --> B\n' });
    await put({ name: 'Doomed', layout: layout() });
    const r = await call('DELETE', `/api/diagrams?project=${enc(proj)}&name=Doomed`);
    expect(r.statusCode).toBe(200);
    const { keptAt } = r.json();
    expect(keptAt).toMatch(/^\.codeworks\/diagram-trash\/Doomed-\d{8}T\d{9}Z\.mmd$/);
    expect(fs.readFileSync(path.join(proj, keptAt), 'utf8')).toBe('graph TD\n    A --> B\n');
    expect(JSON.parse(fs.readFileSync(path.join(proj, keptAt.replace(/\.mmd$/, '.layout.json')), 'utf8'))).toEqual(layout());
    expect(fs.existsSync(path.join(dirOf(), 'Doomed.mmd'))).toBe(false);
    expect(fs.existsSync(path.join(dirOf(), 'Doomed.layout.json'))).toBe(false);
    expect(fs.statSync(path.join(proj, '.codeworks')).mode & 0o077).toBe(0);
    expect(fs.statSync(path.join(proj, '.codeworks', 'diagram-trash')).mode & 0o077).toBe(0);
    expect((await read('Doomed')).statusCode).toBe(404);
    expect((await call('DELETE', `/api/diagrams?project=${enc(proj)}&name=Doomed`)).statusCode).toBe(404);
    // same name again: nothing in the trash is overwritten
    await create({ name: 'Doomed', text: 'graph TD\n    C --> D\n' });
    const r2 = await call('DELETE', `/api/diagrams?project=${enc(proj)}&name=Doomed`);
    expect(r2.statusCode).toBe(200);
    expect(fs.readFileSync(path.join(proj, keptAt), 'utf8')).toBe('graph TD\n    A --> B\n');
    expect(fs.readFileSync(path.join(proj, r2.json().keptAt), 'utf8')).toBe('graph TD\n    C --> D\n');
  });

  it('delete refuses a symlinked .codeworks or trash folder', async () => {
    const p4 = path.join(root, 'trashlink');
    fs.mkdirSync(dirOf(p4), { recursive: true });
    fs.writeFileSync(path.join(dirOf(p4), 'D.mmd'), 'graph TD\n');
    fs.symlinkSync(path.join(tmp, 'outside'), path.join(p4, '.codeworks'));
    const r = await call('DELETE', `/api/diagrams?project=${enc(p4)}&name=D`);
    expect(r.statusCode).toBe(400);
    expect(fs.existsSync(path.join(dirOf(p4), 'D.mmd'))).toBe(true);
    expect(fs.readdirSync(path.join(tmp, 'outside'))).toEqual([]);
    fs.rmSync(path.join(p4, '.codeworks'));
    fs.mkdirSync(path.join(p4, '.codeworks'));
    fs.symlinkSync(path.join(tmp, 'outside'), path.join(p4, '.codeworks', 'diagram-trash'));
    expect((await call('DELETE', `/api/diagrams?project=${enc(p4)}&name=D`)).statusCode).toBe(400);
    expect(fs.existsSync(path.join(dirOf(p4), 'D.mmd'))).toBe(true);
    expect(fs.readdirSync(path.join(tmp, 'outside'))).toEqual([]);
  });
});

describe('what a file holds is kept as it is', () => {
  it('refuses a file that is not UTF-8 instead of opening it, and writes nothing', async () => {
    const dir = path.join(proj, 'docs', 'diagrams');
    fs.mkdirSync(dir, { recursive: true });
    const raw = Buffer.concat([Buffer.from('flowchart TD\n    %% caf'), Buffer.from([0xe9]), Buffer.from('\n    A --> B\n')]);
    fs.writeFileSync(path.join(dir, 'latin.mmd'), raw);
    const r = await call('GET', `/api/diagrams/read?project=${enc(proj)}&name=latin`);
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toContain("isn't UTF-8");
    const w = await call('PUT', '/api/diagrams/write', { project: proj, name: 'latin', text: 'graph TD\n', baseHash: 'x' });
    expect(w.statusCode).toBe(422);
    expect(fs.readFileSync(path.join(dir, 'latin.mmd')).equals(raw)).toBe(true);
  });
  it('a saved file keeps its permissions', async () => {
    const c = await call('POST', '/api/diagrams/create', { project: proj, name: 'modes' });
    const file = path.join(proj, 'docs', 'diagrams', 'modes.mmd');
    fs.chmodSync(file, 0o664);
    await call('PUT', '/api/diagrams/write', { project: proj, name: 'modes', text: 'graph TD\n', baseHash: c.json().hash });
    expect(fs.statSync(file).mode & 0o777).toBe(0o664);
  });
  it('a file others could write stops being so when saved', async () => {
    const c = await call('POST', '/api/diagrams/create', { project: proj, name: 'open-mode' });
    const file = path.join(proj, 'docs', 'diagrams', 'open-mode.mmd');
    fs.chmodSync(file, 0o666);
    await call('PUT', '/api/diagrams/write', { project: proj, name: 'open-mode', text: 'graph TD\n', baseHash: c.json().hash });
    expect(fs.statSync(file).mode & 0o777).toBe(0o664);
  });
  it('never writes through or replaces a link, for the text or the positions', async () => {
    const dir = path.join(proj, 'docs', 'diagrams');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(tmp, 'outside', 'target.txt');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'keep me');
    const before = fs.statSync(target).mode;
    fs.symlinkSync(target, path.join(dir, 'linked.mmd'));
    const noBase = await call('PUT', '/api/diagrams/write', { project: proj, name: 'linked', text: 'graph TD\n' });
    expect(noBase.statusCode).toBe(422);
    expect(fs.lstatSync(path.join(dir, 'linked.mmd')).isSymbolicLink()).toBe(true);
    await call('POST', '/api/diagrams/create', { project: proj, name: 'plain', text: 'graph TD\n' });
    fs.symlinkSync(target, path.join(dir, 'plain.layout.json'));
    const lay = await call('PUT', '/api/diagrams/write', { project: proj, name: 'plain', layout: layout() });
    expect(lay.statusCode).toBe(422);
    expect(fs.lstatSync(path.join(dir, 'plain.layout.json')).isSymbolicLink()).toBe(true);
    // Nothing is half saved: text and positions together, the positions' file refused, and the text isn't written either.
    const both = await call('PUT', '/api/diagrams/write', { project: proj, name: 'plain', text: 'erDiagram\n', layout: layout() });
    expect(both.statusCode).toBe(422);
    expect(fs.readFileSync(path.join(dir, 'plain.mmd'), 'utf8')).toBe('graph TD\n');
    expect(fs.readFileSync(target, 'utf8')).toBe('keep me');
    expect(fs.statSync(target).mode).toBe(before);
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });
  it('a rename differing only in case never replaces another diagram', async () => {
    await call('POST', '/api/diagrams/create', { project: proj, name: 'CaseTest', text: 'graph TD\n    A --> B\n' });
    await call('POST', '/api/diagrams/create', { project: proj, name: 'casetest', text: 'erDiagram\n' });
    const r = await call('POST', '/api/diagrams/rename', { project: proj, name: 'CaseTest', to: 'casetest' });
    expect(r.statusCode).toBe(409);
    const dir = path.join(proj, 'docs', 'diagrams');
    expect(fs.readFileSync(path.join(dir, 'casetest.mmd'), 'utf8')).toBe('erDiagram\n');
    expect(fs.readFileSync(path.join(dir, 'CaseTest.mmd'), 'utf8')).toContain('A --> B');
  });
});

describe('diagram watcher', () => {
  const waitFor = async (cond: () => boolean, ms = 4000) => { const t0 = Date.now(); while (!cond() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 50)); };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('broadcasts every change, ours too (a second window has to hear of it), with the new content\'s hash', async () => {
    const wp = path.join(root, 'watched');
    fs.mkdirSync(path.join(wp, 'docs', 'diagrams'), { recursive: true });
    const msgs: Array<Record<string, unknown>> = [];
    const on = (m: Record<string, unknown>) => { if (m.project === wp) msgs.push(m); };
    ctx.bus.on('broadcast', on);
    const w = startDiagramWatcher(ctx);
    try {
      await sleep(400); // let chokidar finish its first scan
      // our own write (create, then update): announced with its hash, so the window that saved can tell it is its own
      const c = await call('POST', '/api/diagrams/create', { project: wp, name: 'Mine', template: 'flowchart' });
      expect(c.statusCode).toBe(200);
      const w1 = await call('PUT', '/api/diagrams/write', { project: wp, name: 'Mine', text: 'graph TD\n    A --> B\n', baseHash: c.json().hash });
      await waitFor(() => msgs.some((m) => m.hash === w1.json().hash));
      expect(msgs.some((m) => m.hash === w1.json().hash)).toBe(true);
      msgs.length = 0;
      await call('PUT', '/api/diagrams/write', { project: wp, name: 'Mine', layout: layout() });
      await sleep(600);
      expect(msgs).toEqual([]); // positions alone are not announced
      // an outside change is announced, with the new content's hash
      const file = path.join(wp, 'docs', 'diagrams', 'Mine.mmd');
      fs.writeFileSync(file, 'graph TD\n    A --> C\n');
      await waitFor(() => msgs.some((m) => m.kind === 'change'));
      const chg = msgs.find((m) => m.kind === 'change')!;
      expect(chg).toMatchObject({ t: 'file', project: wp, path: 'docs/diagrams/Mine.mmd', kind: 'change' });
      expect(chg.hash).toBe((await call('GET', `/api/diagrams/read?project=${enc(wp)}&name=Mine`)).json().hash);
      // a new file, a layout file and a text file (both ignored), and a removal
      fs.writeFileSync(path.join(wp, 'docs', 'diagrams', 'Other.mmd'), 'erDiagram\n');
      fs.writeFileSync(path.join(wp, 'docs', 'diagrams', 'Other.layout.json'), '{}');
      fs.writeFileSync(path.join(wp, 'docs', 'diagrams', 'notes.txt'), 'x');
      await waitFor(() => msgs.some((m) => m.kind === 'add' && m.path === 'docs/diagrams/Other.mmd'));
      fs.rmSync(path.join(wp, 'docs', 'diagrams', 'Other.mmd'));
      await waitFor(() => msgs.some((m) => m.kind === 'unlink'));
      expect(msgs.some((m) => m.kind === 'unlink' && m.path === 'docs/diagrams/Other.mmd')).toBe(true);
      expect(msgs.every((m) => String(m.path).endsWith('.mmd'))).toBe(true);
      // a file going back to what the server last wrote is announced too (git checkout): it is a change for every window
      const back = await call('PUT', '/api/diagrams/write', { project: wp, name: 'Mine', text: 'graph TD\n    A --> D\n' });
      await waitFor(() => msgs.some((m) => m.hash === back.json().hash));
      fs.writeFileSync(file, 'graph TD\n    A --> E\n');
      await waitFor(() => msgs.filter((m) => m.kind === 'change').length >= 3);
      msgs.length = 0;
      fs.writeFileSync(file, 'graph TD\n    A --> D\n');
      await waitFor(() => msgs.some((m) => m.hash === back.json().hash));
      expect(msgs.some((m) => m.hash === back.json().hash)).toBe(true);
    } finally {
      ctx.bus.off('broadcast', on);
      await w.close();
    }
  }, 20_000);

  it('picks up a folder made later or deleted and made again, and announces what is already in it', async () => {
    const wp = path.join(root, 'watched3');
    const dir = path.join(wp, 'docs', 'diagrams');
    fs.mkdirSync(path.join(wp, 'docs'), { recursive: true });
    const msgs: Array<Record<string, unknown>> = [];
    const on = (m: Record<string, unknown>) => { if (m.project === wp) msgs.push(m); };
    ctx.bus.on('broadcast', on);
    const w = startDiagramWatcher(ctx);
    try {
      await sleep(300);
      // Claude makes the folder and the file before CodeWorks has seen the folder.
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'First.mmd'), 'graph TD\n    A --> B\n');
      w.refresh();
      await waitFor(() => msgs.some((m) => m.kind === 'add' && m.path === 'docs/diagrams/First.mmd'));
      expect(msgs.some((m) => m.path === 'docs/diagrams/First.mmd')).toBe(true);
      await sleep(400);
      // The folder goes and comes back: changes in the new one still arrive.
      fs.rmSync(dir, { recursive: true });
      await sleep(300);
      fs.mkdirSync(dir);
      w.refresh();
      await sleep(400);
      fs.writeFileSync(path.join(dir, 'Second.mmd'), 'erDiagram\n');
      await waitFor(() => msgs.some((m) => m.path === 'docs/diagrams/Second.mmd'));
      expect(msgs.some((m) => m.path === 'docs/diagrams/Second.mmd')).toBe(true);
    } finally {
      ctx.bus.off('broadcast', on);
      await w.close();
    }
  }, 20_000);

  it('does not broadcast a symlinked diagram', async () => {
    const wp = path.join(root, 'watched2');
    fs.mkdirSync(path.join(wp, 'docs', 'diagrams'), { recursive: true });
    const msgs: Array<Record<string, unknown>> = [];
    const on = (m: Record<string, unknown>) => { if (m.project === wp) msgs.push(m); };
    ctx.bus.on('broadcast', on);
    const w = startDiagramWatcher(ctx);
    try {
      await sleep(400);
      fs.writeFileSync(path.join(tmp, 'outside', 'x.txt'), 'hello');
      fs.symlinkSync(path.join(tmp, 'outside', 'x.txt'), path.join(wp, 'docs', 'diagrams', 'L.mmd'));
      await sleep(900);
      expect(msgs).toEqual([]);
    } finally {
      ctx.bus.off('broadcast', on);
      await w.close();
    }
  }, 20_000);
});
