import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadFeatures, stopFeatures, featureProblems } from '../../src/features/loader.js';
import { clearHelperMemory, heldRoot, listHelperMemory, pruneHeld, readNotes, walk } from '../../src/features/helper-memory/service.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { browserHeaders } from '../helpers/featureSwitch.js';
import { setViaApacheForTests, type ViaReq } from '../../src/lib/viaApache.js';
import { viaTestHeader } from '../helpers/featureSwitch.js';

// Helper memory: the listing and its path safety (links, odd names, huge files, missing roots), the notes (masked, secrets
// hidden), Clear (moves to the holding area, only for the listing shown, never a path from outside), pruning, and the routes' gates.
// cd server && NODE_ENV=test npx vitest run test/features/helper-memory.test.ts

const KEY = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('-');
let tmp: string; let proj: string; let home: string; let prevHome: string | undefined;
const put = (p: string, text: string) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwhm-')));
  proj = path.join(tmp, 'work', 'shop'); home = path.join(tmp, 'home');
  fs.mkdirSync(proj, { recursive: true }); fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  prevHome = process.env.CODEWORKS_TEST_CLAUDE_HOME; process.env.CODEWORKS_TEST_CLAUDE_HOME = home;
});
afterEach(() => {
  if (prevHome === undefined) delete process.env.CODEWORKS_TEST_CLAUDE_HOME; else process.env.CODEWORKS_TEST_CLAUDE_HOME = prevHome;
  fs.rmSync(path.join(tmp), { recursive: true, force: true });
});
const mem = (scope: 'project' | 'local' | 'user', name: string, file = 'MEMORY.md', text = 'a note\n') =>
  put(path.join(scope === 'user' ? path.join(home, '.claude') : path.join(proj, '.claude'), scope === 'local' ? 'agent-memory-local' : 'agent-memory', name, file), text);

describe('the listing', () => {
  it('lists the three places with reach, counts, size and whether MEMORY.md is longer than Claude loads', async () => {
    mem('project', 'reviewer', 'MEMORY.md', 'x\n'.repeat(250));
    mem('project', 'reviewer', 'topic.md', 'hello');
    mem('local', 'tester');
    mem('user', 'planner');
    put(path.join(proj, '.claude', 'agents', 'reviewer.md'), '---\nname: reviewer\n---\nbody');
    const r = await listHelperMemory(proj);
    const by = Object.fromEntries(r.folders.map((f) => [`${f.scope}:${f.name}`, f]));
    expect(Object.keys(by).sort()).toEqual(['local:tester', 'project:reviewer', 'user:planner']);
    expect(by['project:reviewer']).toMatchObject({ count: 2, defined: true, index: { lines: 250, longer: true } });
    expect(by['project:reviewer'].scopeText).toContain('shared through git');
    expect(by['local:tester']).toMatchObject({ defined: false, index: { longer: false } });
    expect(by['user:planner'].scopeText).toContain('every project');
    expect(by['project:reviewer'].tracked === null || by['project:reviewer'].tracked === 0).toBe(true);
  });
  it('says nothing is found when there are no roots, and ignores odd names and a root that is a link', async () => {
    const r = await listHelperMemory(proj);
    expect(r.folders).toEqual([]);
    expect(r.note).toContain('No helper memory found');
    mem('project', 'ok');
    fs.mkdirSync(path.join(proj, '.claude', 'agent-memory', '.hidden'));
    fs.mkdirSync(path.join(proj, '.claude', 'agent-memory', 'sp ace'));
    expect((await listHelperMemory(proj)).folders.map((f) => f.name)).toEqual(['ok']);
    fs.rmSync(path.join(proj, '.claude', 'agent-memory-local'), { recursive: true, force: true });
    fs.mkdirSync(path.join(tmp, 'elsewhere', 'x'), { recursive: true });
    fs.symlinkSync(path.join(tmp, 'elsewhere'), path.join(proj, '.claude', 'agent-memory-local'));
    const r2 = await listHelperMemory(proj);
    expect(r2.folders.some((f) => f.scope === 'local')).toBe(false);
    expect(r2.roots.find((x) => x.scope === 'local')!.found).toBe(false);
  });
  it('a helper folder that is a link is listed as a link and never opened; links inside are counted, not followed', async () => {
    fs.mkdirSync(path.join(tmp, 'secret'), { recursive: true });
    put(path.join(tmp, 'secret', 'k.md'), 'PRIVATE');
    mem('project', 'real', 'a.md', 'one');
    fs.symlinkSync(path.join(tmp, 'secret'), path.join(proj, '.claude', 'agent-memory', 'linked'));
    fs.symlinkSync(path.join(tmp, 'secret'), path.join(proj, '.claude', 'agent-memory', 'real', 'inner'));
    const r = await listHelperMemory(proj);
    expect(r.folders.find((f) => f.name === 'linked')).toMatchObject({ problem: expect.stringContaining('link'), count: 0 });
    expect(r.folders.find((f) => f.name === 'real')).toMatchObject({ count: 1, links: 1 });
    expect(JSON.stringify(r)).not.toContain('PRIVATE');
    expect('error' in readNotes(proj, 'project', 'linked')).toBe(true);
  });
  it('a huge MEMORY.md is flagged without being read; walking stops at its limits', async () => {
    mem('project', 'big', 'MEMORY.md', 'y'.repeat(2 * 1024 * 1024));
    expect((await listHelperMemory(proj)).folders[0].index!.longer).toBe(true);
    for (let i = 0; i < 2100; i++) put(path.join(proj, '.claude', 'agent-memory', 'many', `f${i}.md`), '');
    expect(walk(path.join(proj, '.claude', 'agent-memory', 'many')).truncated).toBe(true);
  });
});

describe('the notes', () => {
  it('shows notes masked, hides one that looks like a key, and refuses odd names and unknown folders', () => {
    mem('project', 'rev', 'MEMORY.md', '- [a](a.md)\n');
    mem('project', 'rev', 'a.md', `use token ${KEY} sometimes\nplain line`);
    mem('project', 'rev', 'b.md', `password: hunter2hunter2\n${'Z'.repeat(1300)}`);
    const r = readNotes(proj, 'project', 'rev');
    if ('error' in r) throw new Error(r.error);
    expect(r.notes.map((n) => n.file)).toEqual(['MEMORY.md', 'a.md', 'b.md']);
    const a = r.notes.find((n) => n.file === 'a.md')!;
    expect(a.hidden ?? a.text).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
    expect(r.notes.find((n) => n.file === 'b.md')!.hidden).toContain('Hidden');
    expect(readNotes(proj, 'project', '../home')).toMatchObject({ status: 400 });
    expect(readNotes(proj, 'project', 'nope')).toMatchObject({ status: 404 });
    expect(readNotes(proj, 'other' as never, 'rev')).toMatchObject({ status: 400 });
  });
});

describe('Clear', () => {
  const token = async (scope: string, name: string) => (await listHelperMemory(proj)).folders.find((f) => f.scope === scope && f.name === name)!.token;
  it('moves the folder to the holding area for the listing shown; a changed folder, a wrong token or a path is refused', async () => {
    mem('project', 'rev', 'a.md', 'one');
    fs.mkdirSync(path.join(tmp, 'held'));
    const t = await token('project', 'rev');
    expect(await clearHelperMemory(proj, 'project', 'rev', 'f'.repeat(40))).toMatchObject({ status: 409 });
    expect(await clearHelperMemory(proj, 'project', 'rev', 'nope')).toMatchObject({ status: 400 });
    expect(await clearHelperMemory(proj, 'project', '../x', t)).toMatchObject({ status: 400 });
    expect(await clearHelperMemory(proj, 'project', '..', t)).toMatchObject({ status: 400 });
    expect(await clearHelperMemory(proj, 'project', 'other', t)).toMatchObject({ status: 404 });
    mem('project', 'rev', 'b.md', 'changed meanwhile');
    expect(await clearHelperMemory(proj, 'project', 'rev', t)).toMatchObject({ status: 409 });
    expect(fs.existsSync(path.join(proj, '.claude', 'agent-memory', 'rev', 'a.md'))).toBe(true);
    const t2 = await token('project', 'rev');
    const r = await clearHelperMemory(proj, 'project', 'rev', t2);
    if ('error' in r) throw new Error(r.error);
    expect(fs.existsSync(path.join(proj, '.claude', 'agent-memory', 'rev'))).toBe(false);
    expect(fs.readFileSync(path.join(r.held, 'a.md'), 'utf8')).toBe('one');
    expect(r.held.startsWith(heldRoot())).toBe(true);
    // the rest of the project is untouched
    expect(fs.existsSync(path.join(proj, '.claude', 'agent-memory'))).toBe(true);
    fs.rmSync(r.held, { recursive: true, force: true });
  });
  it('a link in the folder is moved as a link; what it points to is untouched', async () => {
    fs.mkdirSync(path.join(tmp, 'secret'));
    put(path.join(tmp, 'secret', 'k.md'), 'KEEP');
    mem('local', 'lk', 'a.md', 'x');
    fs.symlinkSync(path.join(tmp, 'secret'), path.join(proj, '.claude', 'agent-memory-local', 'lk', 'inner'));
    const r = await clearHelperMemory(proj, 'local', 'lk', await token('local', 'lk'));
    if ('error' in r) throw new Error(r.error);
    expect(fs.readFileSync(path.join(tmp, 'secret', 'k.md'), 'utf8')).toBe('KEEP');
    expect(fs.lstatSync(path.join(r.held, 'inner')).isSymbolicLink()).toBe(true);
    fs.rmSync(r.held, { recursive: true, force: true });
  });
  it('a helper folder that is itself a link is moved as the link', async () => {
    fs.mkdirSync(path.join(tmp, 'secret'));
    put(path.join(tmp, 'secret', 'k.md'), 'KEEP');
    fs.mkdirSync(path.join(proj, '.claude', 'agent-memory'), { recursive: true });
    fs.symlinkSync(path.join(tmp, 'secret'), path.join(proj, '.claude', 'agent-memory', 'ln'));
    const r = await clearHelperMemory(proj, 'project', 'ln', await token('project', 'ln'));
    if ('error' in r) throw new Error(r.error);
    expect(fs.readFileSync(path.join(tmp, 'secret', 'k.md'), 'utf8')).toBe('KEEP');
    fs.rmSync(r.held, { recursive: true, force: true });
  });
  it('held folders are pruned after 30 days (and a project\'s on request), other names are left alone', async () => {
    mem('user', 'p1', 'a.md', 'x');
    const r = await clearHelperMemory(proj, 'user', 'p1', await token('user', 'p1'), Date.now() - 31 * 86_400_000);
    if ('error' in r) throw new Error(r.error);
    fs.mkdirSync(path.join(heldRoot(), 'not-ours'), { recursive: true });
    expect(pruneHeld(Date.now())).toBeGreaterThanOrEqual(1);
    expect(fs.existsSync(r.held)).toBe(false);
    expect(fs.existsSync(path.join(heldRoot(), 'not-ours'))).toBe(true);
    fs.rmSync(path.join(heldRoot(), 'not-ours'), { recursive: true, force: true });
  });
});

describe('Clear, the hard parts', () => {
  const token = async (scope: string, name: string) => (await listHelperMemory(proj)).folders.find((f) => f.scope === scope && f.name === name)!.token;
  afterEach(() => { vi.restoreAllMocks(); });
  it('across filesystems (EXDEV once) the copy path keeps links as links and leaves what they point to alone', async () => {
    fs.mkdirSync(path.join(tmp, 'secret')); put(path.join(tmp, 'secret', 'k.md'), 'KEEP');
    mem('local', 'xd', 'a.md', 'x');
    fs.symlinkSync(path.join(tmp, 'secret'), path.join(proj, '.claude', 'agent-memory-local', 'xd', 'inner'));
    const t = await token('local', 'xd');
    const real = fs.renameSync.bind(fs);
    let thrown = 0;
    vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      if (String(b).startsWith(heldRoot()) && !thrown) { thrown++; throw Object.assign(new Error('x'), { code: 'EXDEV' }); }
      return real(a, b);
    });
    const r = await clearHelperMemory(proj, 'local', 'xd', t);
    if ('error' in r) throw new Error(r.error);
    expect(thrown).toBe(1);
    expect(fs.lstatSync(path.join(r.held, 'inner')).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(tmp, 'secret', 'k.md'), 'utf8')).toBe('KEEP');
    expect(fs.readdirSync(path.join(proj, '.claude', 'agent-memory-local'))).toEqual([]);
    expect(r).toMatchObject({ restoreAs: 'xd', from: path.join(fs.realpathSync(proj), '.claude', 'agent-memory-local', 'xd') });
    fs.rmSync(r.held, { recursive: true, force: true });
  });
  it('a failed copy puts the folder back; a failed removal afterwards is a warning with the copy safe', async () => {
    mem('user', 'cp', 'a.md', 'x');
    const real = fs.renameSync.bind(fs);
    vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => { if (String(b).startsWith(heldRoot())) throw Object.assign(new Error('x'), { code: 'EXDEV' }); return real(a, b); });
    const cp = vi.spyOn(fs, 'cpSync').mockImplementationOnce(() => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); });
    const bad = await clearHelperMemory(proj, 'user', 'cp', await token('user', 'cp'));
    expect(bad).toMatchObject({ status: 500, error: expect.stringContaining('put back') });
    expect(fs.existsSync(path.join(home, '.claude', 'agent-memory', 'cp', 'a.md'))).toBe(true);
    cp.mockRestore();
    vi.spyOn(fs, 'rmSync').mockImplementationOnce(() => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); });
    const warn = await clearHelperMemory(proj, 'user', 'cp', await token('user', 'cp'));
    if ('error' in warn) throw new Error(warn.error);
    expect(warn.warning).toContain('partly removed');
    expect(fs.readFileSync(path.join(warn.held, 'a.md'), 'utf8')).toBe('x');
    vi.restoreAllMocks();
    fs.rmSync(warn.held, { recursive: true, force: true });
  });
  it('a holding folder that is a link is refused and nothing moves', async () => {
    mem('user', 'hl', 'a.md', 'x');
    const t = await token('user', 'hl');
    fs.mkdirSync(path.join(tmp, 'elsewhere'));
    fs.rmSync(heldRoot(), { recursive: true, force: true });
    fs.symlinkSync(path.join(tmp, 'elsewhere'), heldRoot());
    try {
      expect(await clearHelperMemory(proj, 'user', 'hl', t)).toMatchObject({ status: 409 });
      expect(fs.readdirSync(path.join(tmp, 'elsewhere'))).toEqual([]);
      expect(fs.existsSync(path.join(home, '.claude', 'agent-memory', 'hl', 'a.md'))).toBe(true);
    } finally { fs.unlinkSync(heldRoot()); }
  });
  it('the second account has its own user folder; erasing a project leaves every-project folders alone', async () => {
    put(path.join(home, '.claude2', 'agent-memory', 'two', 'a.md'), 'x');
    expect((await listHelperMemory(proj)).folders.find((f) => f.scope === 'user2')).toMatchObject({ name: 'two', scopeText: expect.stringContaining('claude2') });
    mem('user', 'ev', 'a.md', 'x'); mem('project', 'ep', 'a.md', 'x');
    const u = await clearHelperMemory(proj, 'user', 'ev', await token('user', 'ev'));
    const pr = await clearHelperMemory(proj, 'project', 'ep', await token('project', 'ep'));
    if ('error' in u || 'error' in pr) throw new Error('clear failed');
    pruneHeld(Date.now(), path.join(tmp, 'work', '.', 'shop'));
    expect(fs.existsSync(u.held)).toBe(true);
    expect(fs.existsSync(pr.held)).toBe(false);
    fs.rmSync(u.held, { recursive: true, force: true });
  });
  it('a MEMORY.md over about 100 KB is "longer" without being read; an unwalked folder cannot be cleared', async () => {
    mem('project', 'huge', 'MEMORY.md', 'y\n'.repeat(80 * 1024));
    expect((await listHelperMemory(proj)).folders[0].index).toMatchObject({ lines: null, longer: true });
    fs.rmSync(path.join(proj, '.claude'), { recursive: true });
    for (const n of ['a1', 'a2', 'a3']) mem('project', n, 'x.md', 'x');
    const r = await listHelperMemory(proj, 2000);
    const by = Object.fromEntries(r.folders.map((f) => [f.name, f]));
    expect(by.a1.token).toMatch(/^[0-9a-f]{40}$/);
    expect(by.a2.problem).toContain('not counted');
    expect(by.a2.token).toBe('');
    expect(await clearHelperMemory(proj, 'project', 'a2', by.a2.token)).toMatchObject({ status: 400 });
    expect(fs.existsSync(path.join(proj, '.claude', 'agent-memory', 'a2', 'x.md'))).toBe(true);
  });
});

describe('the routes', () => {
  let t: TestCtx; let app: FastifyInstance; let root: string; let p: string; let wasVia: ((r: ViaReq) => boolean) | null = null;
  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwhmr-')));
    p = path.join(root, 'shop'); fs.mkdirSync(path.join(p, '.git'), { recursive: true });
    put(path.join(p, '.claude', 'agent-memory', 'rev', 'MEMORY.md'), 'note\n');
    t = makeCtx([root]);
    const f = await loadFeatures(t.ctx);
    expect(featureProblems().filter((x) => x.includes('helper-memory'))).toEqual([]);
    app = await buildApp(t.ctx, [f.routes]);
    wasVia = setViaApacheForTests(viaTestHeader);
  });
  afterAll(async () => { setViaApacheForTests(wasVia); await stopFeatures(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  const q = (x: string) => encodeURIComponent(x);
  it('lists for a project folder; refuses relative, outside and root folders; needs the login', async () => {
    const h = browserHeaders(t);
    const ok = await app.inject({ method: 'GET', url: `/api/helper-memory?project=${q(p)}`, headers: h });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().folders.map((f: { name: string }) => f.name)).toContain('rev');
    for (const bad of ['', '?project=rel/x', `?project=${q(os.tmpdir())}`, `?project=${q(root)}`]) {
      expect((await app.inject({ method: 'GET', url: `/api/helper-memory${bad}`, headers: h })).statusCode).toBe(400);
    }
    expect([401, 403]).toContain((await app.inject({ method: 'GET', url: `/api/helper-memory?project=${q(p)}` })).statusCode);
  });
  it('notes and clear are the person\'s only: without Apache\'s stamp (a session-style call) they are 403 and nothing moves', async () => {
    const plain = { ...browserHeaders(t) };
    delete (plain as Record<string, string>)['x-codeworks-via'];
    setViaApacheForTests(null);
    try {
      const n = await app.inject({ method: 'GET', url: `/api/helper-memory/notes?project=${q(p)}&scope=project&name=rev`, headers: plain });
      expect(n.statusCode).toBe(403);
      const c = await app.inject({ method: 'POST', url: '/api/helper-memory/clear', payload: { project: p, scope: 'project', name: 'rev', token: 'a'.repeat(40) }, headers: plain });
      expect(c.statusCode).toBe(403);
    } finally { setViaApacheForTests(viaTestHeader); }
    expect(fs.existsSync(path.join(p, '.claude', 'agent-memory', 'rev'))).toBe(true);
  });
  it('as the person: notes are read, clear needs the listing\'s token and then moves the folder', async () => {
    const h = browserHeaders(t);
    const n = await app.inject({ method: 'GET', url: `/api/helper-memory/notes?project=${q(p)}&scope=project&name=rev`, headers: h });
    expect(n.statusCode).toBe(200);
    expect(n.json().notes[0].text).toContain('note');
    const list = (await app.inject({ method: 'GET', url: `/api/helper-memory?project=${q(p)}`, headers: h })).json();
    const tok = list.folders.find((f: { name: string }) => f.name === 'rev').token;
    expect((await app.inject({ method: 'POST', url: '/api/helper-memory/clear', payload: { project: p, scope: 'project', name: 'rev' }, headers: h })).statusCode).toBe(400);
    const c = await app.inject({ method: 'POST', url: '/api/helper-memory/clear', payload: { project: p, scope: 'project', name: 'rev', token: tok }, headers: h });
    expect(c.statusCode).toBe(200);
    expect(fs.existsSync(path.join(p, '.claude', 'agent-memory', 'rev'))).toBe(false);
    fs.rmSync(c.json().held, { recursive: true, force: true });
  });
});
