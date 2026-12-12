import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import noteRoutes from '../src/routes/notes.js';
import { makeCtx, type TestCtx } from './testctx.js';

let t: TestCtx;
let app: FastifyInstance;
let root: string;
let proj: string;
let outside: string;
const call = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: unknown, login = true) =>
  app.inject({ method, url, payload: payload as object, headers: login ? { cookie: t.cookie, 'x-csrf-token': t.csrf } : {} });
const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
const read = (name: string) => call('GET', `/api/notes/read?${q({ project: proj, name })}`);

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwnotes-')));
  proj = path.join(root, 'projects', 'demo');
  outside = path.join(root, 'outside');
  fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(outside);
  t = makeCtx([path.join(root, 'projects')]);
  app = await buildApp(t.ctx, [noteRoutes]);
});
afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });

describe('Notepad notes', () => {
  it('requires login', async () => {
    expect((await call('GET', `/api/notes?${q({ project: proj })}`, undefined, false)).statusCode).toBe(401);
  });

  it('creates, reads and lists a note in <project>/.codeworks/notes', async () => {
    expect((await call('GET', `/api/notes?${q({ project: proj })}`)).json().notes).toEqual([]);
    const w = await call('PUT', '/api/notes/write', { project: proj, name: 'ideas', text: 'Rules tab first\nthen nudges', baseHash: null });
    expect(w.statusCode).toBe(200);
    expect(w.json().path).toBe(path.join(proj, '.codeworks', 'notes', 'ideas.md'));
    const r = (await read('ideas')).json();
    expect(r).toMatchObject({ text: 'Rules tab first\nthen nudges', hash: w.json().hash, path: w.json().path });
    const h = (await call('GET', `/api/notes/read?${q({ project: proj, name: 'ideas', hashOnly: '1' })}`)).json();
    expect(h).toEqual({ hash: w.json().hash, mtime: expect.any(Number) });
    const list = (await call('GET', `/api/notes?${q({ project: proj })}`)).json().notes;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: 'ideas', preview: 'Rules tab first then nudges' });
  });

  it('never overwrites an edit made meanwhile: 409 with what is on disk now', async () => {
    const r = (await read('ideas')).json();
    fs.writeFileSync(r.path, 'Claude added a line\n'); // someone else changed it
    const stale = await call('PUT', '/api/notes/write', { project: proj, name: 'ideas', text: 'mine', baseHash: r.hash });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().text).toBe('Claude added a line\n');
    const ok = await call('PUT', '/api/notes/write', { project: proj, name: 'ideas', text: 'mine', baseHash: stale.json().hash });
    expect(ok.statusCode).toBe(200);
    // "new note" when one exists already
    expect((await call('PUT', '/api/notes/write', { project: proj, name: 'ideas', text: 'x', baseHash: null })).statusCode).toBe(409);
  });

  it('renames and deletes', async () => {
    await call('PUT', '/api/notes/write', { project: proj, name: 'other', text: 'o', baseHash: null });
    expect((await call('POST', '/api/notes/rename', { project: proj, from: 'other', to: 'ideas' })).statusCode).toBe(409);
    expect((await call('POST', '/api/notes/rename', { project: proj, from: 'other', to: 'todo list' })).statusCode).toBe(200);
    expect((await read('other')).statusCode).toBe(404);
    expect((await read('todo list')).json().text).toBe('o');
    expect((await call('POST', '/api/notes/delete', { project: proj, name: 'todo list' })).statusCode).toBe(200);
    expect((await read('todo list')).statusCode).toBe(404);
  });

  it('refuses bad names, folders outside the projects, notes over 2 MB, and linked note files', async () => {
    expect((await call('PUT', '/api/notes/write', { project: proj, name: '../x', text: 'x', baseHash: null })).statusCode).toBe(400);
    expect((await call('PUT', '/api/notes/write', { project: outside, name: 'x', text: 'x', baseHash: null })).statusCode).toBe(400);
    expect((await call('PUT', '/api/notes/write', { project: proj, name: 'big', text: 'x'.repeat(2 * 1024 * 1024 + 1), baseHash: null })).statusCode).toBe(413);
    fs.writeFileSync(path.join(outside, 'secret.md'), 'secret');
    fs.symlinkSync(path.join(outside, 'secret.md'), path.join(proj, '.codeworks', 'notes', 'linked.md'));
    expect((await read('linked')).statusCode).toBe(400);
    expect((await call('GET', `/api/notes?${q({ project: proj })}`)).json().notes.map((n: { name: string }) => n.name)).not.toContain('linked');
  });

  it('Save as file: a copy inside the project only; replaces a file only when asked', async () => {
    const e = await call('POST', '/api/notes/export', { project: proj, name: 'ideas', to: 'docs/spec.md' });
    expect(e.statusCode).toBe(200);
    expect(e.json().path).toBe(path.join(proj, 'docs', 'spec.md'));
    expect(fs.readFileSync(path.join(proj, 'docs', 'spec.md'), 'utf8')).toBe('mine');
    const again = await call('POST', '/api/notes/export', { project: proj, name: 'ideas', to: 'docs/spec.md' });
    expect(again.statusCode).toBe(409);
    expect(again.json().exists).toBe(true);
    expect((await call('POST', '/api/notes/export', { project: proj, name: 'ideas', to: 'docs/spec.md', overwrite: true })).statusCode).toBe(200);
    for (const to of ['../escape.md', '/etc/x.md', '.git/config', 'a/../../escape.md', '']) {
      expect((await call('POST', '/api/notes/export', { project: proj, name: 'ideas', to })).statusCode).toBe(400);
    }
    // A folder in the project that links outside it: refused, and nothing is created out there.
    fs.symlinkSync(outside, path.join(proj, 'out'));
    expect((await call('POST', '/api/notes/export', { project: proj, name: 'ideas', to: 'out/new/x.md' })).statusCode).toBe(400);
    expect(fs.existsSync(path.join(outside, 'new'))).toBe(false);
    expect((await call('POST', '/api/notes/export', { project: proj, name: 'nope', to: 'docs/y.md' })).statusCode).toBe(404);
  });
});

describe('Notepad notes are readable only by the owner’s account', () => {
  const modeOf = (p: string) => fs.lstatSync(p).mode & 0o7777;
  let other: string;
  let umask: number;
  // The server's umask 077 (config.ts) would make new folders private by itself: the usual 022 here, so what these
  // tests see is this feature's doing.
  beforeAll(() => { umask = process.umask(0o022); });
  afterAll(() => { process.umask(umask); });
  beforeAll(() => {
    // A project whose .codeworks was made before (open to every account), with an old note in it.
    other = path.join(root, 'projects', 'older');
    fs.mkdirSync(path.join(other, '.codeworks', 'notes'), { recursive: true });
    fs.chmodSync(path.join(other, '.codeworks'), 0o755);
    fs.chmodSync(path.join(other, '.codeworks', 'notes'), 0o755);
    fs.writeFileSync(path.join(other, '.codeworks', 'notes', 'old.md'), 'old', { mode: 0o644 });
  });

  it('a new note: .codeworks and notes are 0700 and the note file 0600; Save as file stays an ordinary project file', async () => {
    const fresh = path.join(root, 'projects', 'fresh');
    fs.mkdirSync(fresh);
    const w = await call('PUT', '/api/notes/write', { project: fresh, name: 'n', text: 'hello', baseHash: null });
    expect(w.statusCode).toBe(200);
    expect(modeOf(path.join(fresh, '.codeworks'))).toBe(0o700);
    expect(modeOf(path.join(fresh, '.codeworks', 'notes'))).toBe(0o700);
    expect(modeOf(w.json().path)).toBe(0o600);
    expect((await call('POST', '/api/notes/export', { project: fresh, name: 'n', to: 'docs/n.md' })).statusCode).toBe(200);
    expect(modeOf(path.join(fresh, 'docs', 'n.md'))).toBe(0o644);
  });

  it('a project made before: listing and reading change nothing; the first save tightens the folders and that note', async () => {
    expect((await call('GET', `/api/notes?${q({ project: other })}`)).statusCode).toBe(200);
    expect((await call('GET', `/api/notes/read?${q({ project: other, name: 'old' })}`)).statusCode).toBe(200);
    expect(modeOf(path.join(other, '.codeworks'))).toBe(0o755);
    const r = (await call('GET', `/api/notes/read?${q({ project: other, name: 'old' })}`)).json();
    expect((await call('PUT', '/api/notes/write', { project: other, name: 'old', text: 'new', baseHash: r.hash })).statusCode).toBe(200);
    expect(modeOf(path.join(other, '.codeworks'))).toBe(0o700);
    expect(modeOf(path.join(other, '.codeworks', 'notes'))).toBe(0o700);
    expect(modeOf(path.join(other, '.codeworks', 'notes', 'old.md'))).toBe(0o600);
  });

  it('renaming a note tightens the folders too', async () => {
    fs.chmodSync(path.join(other, '.codeworks'), 0o755);
    fs.chmodSync(path.join(other, '.codeworks', 'notes'), 0o755);
    expect((await call('POST', '/api/notes/rename', { project: other, from: 'old', to: 'renamed' })).statusCode).toBe(200);
    expect(modeOf(path.join(other, '.codeworks'))).toBe(0o700);
    expect(modeOf(path.join(other, '.codeworks', 'notes'))).toBe(0o700);
  });

  it('a renamed note file is 0600, even one made open to every account', async () => {
    const open = path.join(other, '.codeworks', 'notes', 'open.md');
    fs.writeFileSync(open, 'made by a shell', { mode: 0o644 });
    fs.chmodSync(open, 0o644);
    expect((await call('POST', '/api/notes/rename', { project: other, from: 'open', to: 'moved' })).statusCode).toBe(200);
    const moved = path.join(other, '.codeworks', 'notes', 'moved.md');
    expect(modeOf(moved)).toBe(0o600);
    expect(fs.readFileSync(moved, 'utf8')).toBe('made by a shell');
  });

  it('says whether a note looks like it holds a key or password (the Clipboard history check)', async () => {
    const key = ['GOOGLE_API_KEY=AI', 'za', 'SyD4kq7Lm2Xv9Qw3Er8Ty1Ui6Op0As5Df7Gh'].join(''); // made up, built at run time
    const w = await call('PUT', '/api/notes/write', { project: proj, name: 'keys', text: `deploy notes\n${key}\n`, baseHash: null });
    expect(w.json().secretish).toBe(true);
    expect((await read('keys')).json().secretish).toBe(true);
    const plain = await call('PUT', '/api/notes/write', { project: proj, name: 'keys', text: 'Rules tab first, then nudges', baseHash: w.json().hash });
    expect(plain.json().secretish).toBe(false);
    expect((await read('keys')).json().secretish).toBe(false);
    // The quick change check stays as it was: no text, no check.
    expect((await call('GET', `/api/notes/read?${q({ project: proj, name: 'keys', hashOnly: '1' })}`)).json()).toEqual({ hash: plain.json().hash, mtime: expect.any(Number) });
  });

  it('checks only the first 256 KB of a note for a key or password (it runs on every read and autosave)', async () => {
    const key = ['GOOGLE_API_KEY=AI', 'za', 'SyD4kq7Lm2Xv9Qw3Er8Ty1Ui6Op0As5Df7Gh'].join(''); // made up, built at run time
    const filler = 'Rules tab first, then nudges.\n'.repeat(Math.ceil((300 * 1024) / 30)); // about 300 KB of plain lines
    const early = await call('PUT', '/api/notes/write', { project: proj, name: 'long', text: `${key}\n${filler}`, baseHash: null });
    expect(early.json().secretish).toBe(true);
    expect((await read('long')).json().secretish).toBe(true);
    const late = await call('PUT', '/api/notes/write', { project: proj, name: 'long', text: `${filler}${key}\n`, baseHash: early.json().hash });
    expect(late.statusCode).toBe(200);
    expect(late.json().secretish).toBe(false);
    expect((await read('long')).json().secretish).toBe(false);
  });
});
