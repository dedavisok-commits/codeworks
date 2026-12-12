import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { openDb, EventStore, KV } from '../src/lib/db.js';
import { Auth, COOKIE } from '../src/lib/auth.js';
import { Bus } from '../src/lib/bus.js';
import { Tmux } from '../src/services/tmux.js';
import { SettingsStore } from '../src/services/settings.js';
import { Sessions } from '../src/services/sessions.js';
import { buildApp } from '../src/app.js';
import boardAiRoutes, { validateInboxItem, normalizeMermaid, MAX_INBOX_BYTES, CLAIM_STALE_MS, MAX_ATTEMPTS } from '../src/routes/boardAi.js';
import type { Ctx } from '../src/ctx.js';

let tmp: string, root: string, proj: string, design: string, app: FastifyInstance, cookie: string, csrf: string;

const call = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
  app.inject({ method, url, payload: payload as object, headers: { cookie: `${COOKIE}=${cookie}`, 'x-csrf-token': csrf } });
const inboxUrl = (name: string, p = proj, extra = '') => `/api/boards/inbox?project=${encodeURIComponent(p)}&name=${encodeURIComponent(name)}${extra}`;
const claim = (name: string, p = proj, extra = '') => call('GET', inboxUrl(name, p, extra));
const done = (body: Record<string, unknown>) => call('POST', '/api/boards/inbox/done', { project: proj, ...body });
const inbox = (name: string) => path.join(design, `${name}.add.json`);
const errFile = (name: string) => path.join(design, `${name}.add.error.txt`);
const put = (name: string, content: unknown) => fs.writeFileSync(inbox(name), typeof content === 'string' ? content : JSON.stringify(content));
const claimsOf = (name: string) => fs.readdirSync(design).filter((f) => f.startsWith(`.${name}.add.json.claim-`));
const MERMAID = { mermaid: 'flowchart LR\n  A[Browser] --> B[API]', note: 'Request flow' };

beforeAll(async () => {
  process.env.LOG_LEVEL = 'silent';
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cwboardai-'));
  root = path.join(tmp, 'projects');
  proj = path.join(root, 'demo');
  design = path.join(proj, 'docs', 'design');
  fs.mkdirSync(design, { recursive: true });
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
  app = await buildApp(ctx, [boardAiRoutes]);
});
afterAll(async () => { await app.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
beforeEach(() => { for (const f of fs.readdirSync(design)) fs.rmSync(path.join(design, f), { recursive: true, force: true }); });

describe('GET /api/boards/inbox', () => {
  it('requires login, and CSRF for done', async () => {
    expect((await app.inject({ method: 'GET', url: inboxUrl('b') })).statusCode).toBe(401);
    const r = await app.inject({ method: 'POST', url: '/api/boards/inbox/done', payload: { project: proj, name: 'b', token: '1', ok: true }, headers: { cookie: `${COOKIE}=${cookie}` } });
    expect(r.statusCode).toBe(403);
  });

  it('rejects bad board names and projects outside the roots', async () => {
    for (const name of ['../evil', 'a/b', '..', '.hidden', '', 'x'.repeat(62), 'a.b', 'a\0b']) expect((await claim(name)).statusCode, JSON.stringify(name)).toBe(400);
    expect((await claim('b', path.join(tmp, 'outside'))).statusCode).toBe(400);
    expect((await claim('b', '/etc')).statusCode).toBe(400);
    expect((await claim('b', 'demo')).statusCode).toBe(400);
    expect((await claim('b', proj + '/../../outside')).statusCode).toBe(400);
  });

  it('returns 404 (or {item: null} with quiet=1) when nothing is waiting', async () => {
    expect((await claim('none')).statusCode).toBe(404);
    const quiet = await claim('none', proj, '&quiet=1');
    expect(quiet.statusCode).toBe(200);
    expect(quiet.json()).toEqual({ item: null });
    const p2 = path.join(root, 'nodesign');
    fs.mkdirSync(p2, { recursive: true });
    expect((await claim('none', p2)).statusCode).toBe(404); // no docs/design folder at all
  });

  it('claims the drawing once: returns it, removes the file, a second GET is 404, done cleans up', async () => {
    put('Main Board', MERMAID);
    const r = await claim('Main Board');
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.item).toEqual(MERMAID);
    expect(body.file).toBe('docs/design/Main Board.add.json');
    expect(body.token).toMatch(/^\d{13}-1-[0-9a-f]{12}$/);
    expect(fs.existsSync(inbox('Main Board'))).toBe(false);
    expect(claimsOf('Main Board')).toHaveLength(1);
    expect((await claim('Main Board')).statusCode).toBe(404);
    fs.writeFileSync(errFile('Main Board'), 'old problem');
    const d = await done({ name: 'Main Board', token: body.token, ok: true });
    expect(d.statusCode).toBe(200);
    expect(claimsOf('Main Board')).toEqual([]);
    expect(fs.existsSync(errFile('Main Board'))).toBe(false); // a success clears the old error note
    expect((await done({ name: 'Main Board', token: body.token, ok: true })).statusCode).toBe(404);
    expect(fs.readdirSync(design)).toEqual([]);
  });

  it('hands one drawing to exactly one of several windows claiming at once', async () => {
    put('race', MERMAID);
    const rs = await Promise.all(Array.from({ length: 6 }, () => claim('race')));
    expect(rs.filter((r) => r.statusCode === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.statusCode === 404)).toHaveLength(5);
    expect(claimsOf('race')).toHaveLength(1);
  });

  it('normalises the item: mermaid line arrays and fences, note whitespace, a BOM', async () => {
    put('norm', '\uFEFF' + JSON.stringify({ mermaid: ['```mermaid', 'flowchart TD', '  A --> B', '```'], note: '  two\n lines  ', position: 'below', frame: ' Flow ' }));
    const r = await claim('norm');
    expect(r.statusCode).toBe(200);
    expect(r.json().item).toEqual({ mermaid: 'flowchart TD\n  A --> B', note: 'two lines', position: 'below', frame: 'Flow' });
  });

  it('consumes invalid JSON, explains it in <name>.add.error.txt with the original text, answers 422', async () => {
    put('broken', '{"mermaid": "flowchart LR\n A --> B"');
    fs.utimesSync(inbox('broken'), new Date(Date.now() - 10_000), new Date(Date.now() - 10_000)); // not "still being written"
    const r = await claim('broken');
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toMatch(/not valid JSON/);
    expect(r.json().errorFile).toBe('docs/design/broken.add.error.txt');
    const note = fs.readFileSync(errFile('broken'), 'utf8');
    expect(note).toMatch(/could not add docs\/design\/broken\.add\.json/);
    expect(note).toMatch(/not valid JSON/);
    expect(note).toContain('{"mermaid": "flowchart LR');
    expect(fs.existsSync(inbox('broken'))).toBe(false);
    expect(claimsOf('broken')).toEqual([]);
  });

  it('rejects an unsupported shape with a precise reason', async () => {
    put('shape', { elements: [{ type: 'rectangle', x: 0, y: 0 }, { type: 'hexagon', x: 1, y: 1 }] });
    const r = await claim('shape');
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toMatch(/elements\[1\]: type "hexagon" is not supported/);
    expect(fs.readFileSync(errFile('shape'), 'utf8')).toMatch(/hexagon/);
    expect(claimsOf('shape')).toEqual([]);
  });

  it('caps the file at 2 MB (consumed, error note without the content)', async () => {
    put('big', JSON.stringify({ mermaid: 'flowchart LR\n' + 'x'.repeat(MAX_INBOX_BYTES) }));
    const r = await claim('big');
    expect(r.statusCode).toBe(413);
    const note = fs.readFileSync(errFile('big'), 'utf8');
    expect(note).toMatch(/larger than 2 MB/);
    expect(note.length).toBeLessThan(2000);
    expect(fs.existsSync(inbox('big'))).toBe(false);
    expect(claimsOf('big')).toEqual([]);
  });

  it('refuses a symlinked inbox file without reading or touching its target', async () => {
    const secret = path.join(tmp, 'outside', 'secret.json');
    fs.writeFileSync(secret, JSON.stringify(MERMAID));
    fs.symlinkSync(secret, inbox('link'));
    const r = await claim('link');
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/symbolic link/);
    expect(r.body).not.toContain('Browser');
    expect(fs.readFileSync(secret, 'utf8')).toBe(JSON.stringify(MERMAID));
    expect(fs.lstatSync(inbox('link')).isSymbolicLink()).toBe(true); // left alone: refusing is not destructive
    expect(claimsOf('link')).toEqual([]);
  });

  it('refuses a hard-linked inbox file and a non-regular one (a FIFO never hangs the server)', async () => {
    const other = path.join(proj, 'elsewhere.json');
    fs.writeFileSync(other, JSON.stringify(MERMAID));
    fs.linkSync(other, inbox('hard'));
    expect((await claim('hard')).statusCode).toBe(400);
    expect(fs.existsSync(other)).toBe(true);
    fs.mkdirSync(inbox('dir'));
    expect((await claim('dir')).statusCode).toBe(400);
    execFileSync('mkfifo', [inbox('fifo')]);
    expect((await claim('fifo')).statusCode).toBe(400);
  });

  it('refuses a docs/design folder that is a symlink out of the project', async () => {
    const p2 = path.join(root, 'linked');
    fs.mkdirSync(path.join(p2, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'outside', 'x.add.json'), JSON.stringify(MERMAID));
    fs.symlinkSync(path.join(tmp, 'outside'), path.join(p2, 'docs', 'design'));
    const r = await claim('x', p2);
    expect(r.statusCode).toBe(400);
    expect(fs.existsSync(path.join(tmp, 'outside', 'x.add.json'))).toBe(true);
  });

  it('waits for a file that is still being written instead of rejecting half of it', async () => {
    const full = JSON.stringify({ elements: [{ type: 'rectangle', x: 0, y: 0, width: 50, height: 20, label: 'Box' }] });
    const fd = fs.openSync(inbox('slow'), 'w');
    fs.writeSync(fd, full.slice(0, 20));
    const pending = claim('slow');
    setTimeout(() => { fs.writeSync(fd, full.slice(20)); fs.closeSync(fd); }, 300);
    const r = await pending;
    expect(r.statusCode).toBe(200);
    expect(r.json().item.elements[0].label).toBe('Box');
  });

  it('hands an unconfirmed claim out again once it is stale, and gives up after MAX_ATTEMPTS', async () => {
    const old = Date.now() - CLAIM_STALE_MS - 1000;
    fs.writeFileSync(path.join(design, `.again.add.json.claim-${old}-1-0123456789ab`), JSON.stringify(MERMAID));
    const r = await claim('again');
    expect(r.statusCode).toBe(200);
    expect(r.json().token).toMatch(/^\d{13}-2-/);
    expect(claimsOf('again')).toEqual([`.again.add.json.claim-${r.json().token}`]);
    // A fresh claim is left alone.
    expect((await claim('again')).statusCode).toBe(404);
    // Too many attempts: consumed with an explanation.
    fs.rmSync(path.join(design, claimsOf('again')[0]));
    fs.writeFileSync(path.join(design, `.again.add.json.claim-${old}-${MAX_ATTEMPTS}-0123456789ab`), JSON.stringify(MERMAID));
    const g = await claim('again');
    expect(g.statusCode).toBe(422);
    expect(fs.readFileSync(errFile('again'), 'utf8')).toMatch(/failed to add it 3 times/);
    expect(claimsOf('again')).toEqual([]);
  });

  it('hands out a stale claim before a newer inbox file', async () => {
    const old = Date.now() - CLAIM_STALE_MS - 1000;
    fs.writeFileSync(path.join(design, `.order.add.json.claim-${old}-1-0123456789ab`), JSON.stringify({ mermaid: 'flowchart LR\n  Old --> One' }));
    put('order', { mermaid: 'flowchart LR\n  New --> One' });
    expect((await claim('order')).json().item.mermaid).toMatch(/Old/);
    expect((await claim('order')).json().item.mermaid).toMatch(/New/);
  });
});

describe('POST /api/boards/inbox/done', () => {
  it('records why the board could not add a drawing, with the file Claude wrote', async () => {
    put('fail', { mermaid: 'flowchart LR\n  A -->' });
    const { token } = (await claim('fail')).json();
    const r = await done({ name: 'fail', token, ok: false, error: 'Parse error on line 2: expecting a node' });
    expect(r.statusCode).toBe(200);
    expect(r.json().errorFile).toBe('docs/design/fail.add.error.txt');
    const note = fs.readFileSync(errFile('fail'), 'utf8');
    expect(note).toMatch(/Problem: Parse error on line 2/);
    expect(note).toContain('A -->');
    expect(claimsOf('fail')).toEqual([]);
  });

  it('validates its input', async () => {
    expect((await done({ name: 'x', token: '../../etc/passwd', ok: true })).statusCode).toBe(400);
    expect((await done({ name: 'x', token: `${Date.now()}-1-0123456789ab` })).statusCode).toBe(400); // ok missing
    expect((await done({ name: '../x', token: `${Date.now()}-1-0123456789ab`, ok: true })).statusCode).toBe(400);
    expect((await done({ name: 'x', token: `${Date.now()}-1-0123456789ab`, ok: true })).statusCode).toBe(404);
  });
});

describe('validateInboxItem', () => {
  const ok = (raw: unknown) => { const v = validateInboxItem(raw); if (!v.ok) throw new Error(v.error); return v.item; };
  const err = (raw: unknown) => { const v = validateInboxItem(raw); if (v.ok) throw new Error('expected a problem'); return v.error; };

  it('accepts the documented shapes', () => {
    expect(ok({ mermaid: 'sequenceDiagram\n  A->>B: hi' })).toEqual({ mermaid: 'sequenceDiagram\n  A->>B: hi' });
    const els = [
      { type: 'frame', id: 'f', name: 'Login', children: ['t', 'b'] },
      { type: 'text', id: 't', x: 0, y: 0, text: 'Sign in' },
      { type: 'rectangle', id: 'b', x: 0, y: 40, width: 120, height: 40, label: { text: 'Go' } },
      { type: 'ellipse', id: 'e', x: 300, y: 40, label: 'API' },
      { type: 'arrow', start: { id: 'b' }, end: { id: 'e' } },
      { type: 'arrow', x: 0, y: 0, start: { type: 'rectangle' }, end: { type: 'ellipse' } },
      { type: 'line', x: 0, y: 200, points: [[0, 0], [100, 0], [100, 50]] },
    ];
    expect(ok({ elements: els, replace: true, position: 'keep', note: 'n' }).elements).toHaveLength(7);
    expect(ok({ notes: [{ id: 'n1', status: 'done', reply: ' Fixed. ' }, { id: 'n2', reply: 'Which colour?' }] }).notes)
      .toEqual([{ id: 'n1', status: 'done', reply: 'Fixed.' }, { id: 'n2', reply: 'Which colour?' }]);
    expect(ok({ mermaid: 'flowchart LR\n A-->B', notes: [{ id: 'n', status: 'done' }] }).notes).toHaveLength(1);
    expect(ok({ mermaid: 'graph TD\nA-->B', replace: false })).not.toHaveProperty('replace');
  });

  it('explains what is wrong', () => {
    expect(err([])).toMatch(/one JSON object/);
    expect(err({ mermaid: 'x', colour: 'red' })).toMatch(/Unknown key "colour"/);
    expect(err({})).toMatch(/Nothing to add/);
    expect(err({ mermaid: '   ' })).toMatch(/empty/);
    expect(err({ mermaid: 42 })).toMatch(/must be a string/);
    expect(err({ mermaid: 'x'.repeat(50_001) })).toMatch(/limit is 50000/);
    expect(err({ mermaid: 'graph TD\nA-->B', elements: [{ type: 'text', x: 0, y: 0, text: 'a' }] })).toMatch(/not both/);
    expect(err({ elements: [] })).toMatch(/empty/);
    expect(err({ elements: [{ type: 'rectangle' }] })).toMatch(/needs "x" and "y"/);
    expect(err({ elements: [{ type: 'arrow', start: { id: 'a' } }] })).toMatch(/needs "x" and "y" \(or "start"/);
    expect(err({ elements: [{ type: 'rectangle', x: 'left', y: 0 }] })).toMatch(/"x" must be a number/);
    expect(err({ elements: [{ type: 'rectangle', x: 0, y: 0, width: -5 }] })).toMatch(/"width" must be a positive number/);
    expect(err({ elements: [{ type: 'text', x: 0, y: 0 }] })).toMatch(/needs "text"/);
    expect(err({ elements: [{ type: 'text', x: 0, y: 0, text: 'a', label: 'b' }] })).toMatch(/cannot have a "label"/);
    expect(err({ elements: [{ type: 'rectangle', x: 0, y: 0, label: 7 }] })).toMatch(/"label" must be/);
    expect(err({ elements: [{ type: 'rectangle', id: 'a', x: 0, y: 0 }, { type: 'rectangle', id: 'a', x: 0, y: 0 }] })).toMatch(/id "a" is already used by elements\[0\]/);
    expect(err({ elements: [{ type: 'frame', children: ['nope'] }] })).toMatch(/child "nope" is not the id/);
    expect(err({ elements: [{ type: 'frame', id: 'f1', children: ['f2'] }, { type: 'frame', id: 'f2', x: 0, y: 0, width: 10, height: 10, children: [] }] })).toMatch(/cannot be nested/);
    expect(err({ elements: [{ type: 'rectangle', id: 'r', x: 0, y: 0 }, { type: 'frame', children: ['r'] }, { type: 'frame', children: ['r'] }] })).toMatch(/already in another frame/);
    expect(err({ elements: [{ type: 'frame', children: [] }] })).toMatch(/empty frame needs/);
    expect(err({ elements: [{ type: 'line', x: 0, y: 0, points: [[0, 0]] }] })).toMatch(/"points" must be 2 to 1000/);
    expect(err({ elements: [{ type: 'rectangle', x: 0, y: 0, points: [[0, 0], [1, 1]] }] })).toMatch(/only arrows and lines/);
    expect(err({ elements: [{ type: 'rectangle', x: 0, y: 0, start: { id: 'a' } }] })).toMatch(/only arrows can have "start"/);
    expect(err({ elements: [{ type: 'arrow', x: 0, y: 0, start: {} }] })).toMatch(/"start" needs an "id"/);
    expect(err({ elements: [{ type: 'rectangle', x: 0, y: 0, x2: 1, strokeColor: 5 }] })).toMatch(/"strokeColor" must be a short string/);
    expect(err({ elements: [{ type: 'rectangle', x: 1e7, y: 0 }] })).toMatch(/between -1000000 and 1000000/);
    expect(err({ notes: [{ status: 'done' }] })).toMatch(/notes\[0\] needs "id"/);
    expect(err({ notes: [{ id: 'n', status: 'finished' }] })).toMatch(/"done" or "open"/);
    expect(err({ notes: [{ id: 'n' }] })).toMatch(/needs "status": "done" and\/or a "reply"/);
    expect(err({ notes: [{ id: 'n', status: 'done' }], replace: true })).toMatch(/"replace": true needs a drawing/);
    expect(err({ notes: [{ id: 'n', status: 'done' }], frame: 'F' })).toMatch(/"frame" needs a drawing/);
    expect(err({ mermaid: 'graph TD\nA-->B', position: 'left' })).toMatch(/"position" must be/);
    expect(err({ mermaid: 'graph TD\nA-->B', replace: 'yes' })).toMatch(/"replace" must be true or false/);
  });

  it('strips Mermaid fences and joins line arrays', () => {
    expect(normalizeMermaid('```mermaid\ngraph TD\nA-->B\n```')).toBe('graph TD\nA-->B');
    expect(normalizeMermaid(['graph TD', 'A-->B'])).toBe('graph TD\nA-->B');
    expect(normalizeMermaid([1, 2])).toBeNull();
  });
});
