import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import fileRoutes from '../src/routes/files.js';
import { parseStatus } from '../src/services/gitops.js';
import type { Ctx } from '../src/ctx.js';

let tmp: string, proj: string, outside: string, app: FastifyInstance;
const git = (...a: string[]) => execFileSync('git', ['-C', proj, '-c', 'user.name=T', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
const get = async (url: string) => app.inject({ method: 'GET', url });
const q = (p: string, extra = '') => `project=${encodeURIComponent(proj)}&path=${encodeURIComponent(p)}${extra}`;

beforeAll(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwfiles-')));
  proj = path.join(tmp, 'proj'); outside = path.join(tmp, 'secret');
  fs.mkdirSync(proj); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'pw.txt'), 'hunter2');
  fs.symlinkSync(outside, path.join(proj, 'escape'));
  fs.symlinkSync(path.join(outside, 'pw.txt'), path.join(proj, 'pw-link.txt'));
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(proj, 'a.txt'), 'one\ntwo\n');
  fs.writeFileSync(path.join(proj, 'old-name.txt'), 'rename me\nwith some stable content\nline three\n');
  fs.mkdirSync(path.join(proj, 'src')); fs.writeFileSync(path.join(proj, 'src', 'x.ts'), 'export const x = 1;\n');
  fs.mkdirSync(path.join(proj, 'node_modules'));
  git('add', 'a.txt', 'old-name.txt', 'src'); git('commit', '-q', '-m', 'first commit');
  const ctx = { sessions: { resolveProjectDir: (d: string) => {
    const real = fs.realpathSync(d);
    if (real !== tmp && !real.startsWith(tmp + path.sep)) throw new Error('Folder is not inside a configured project root');
    return real;
  } } } as unknown as Ctx;
  app = Fastify();
  await fileRoutes(app, ctx);
});
afterAll(async () => { await app.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

describe('path safety', () => {
  it('rejects ../ traversal, absolute paths outside, and symlink escapes with 403', async () => {
    for (const p of ['../secret/pw.txt', '/etc/passwd', 'escape/pw.txt', 'pw-link.txt', 'src/../../secret/pw.txt']) {
      const r = await get(`/api/files/read?${q(p)}`);
      expect(r.statusCode, p).toBe(403);
    }
    expect((await get(`/api/files/tree?${q('escape')}`)).statusCode).toBe(403);
    expect((await get(`/api/files/tree?${q('..')}`)).statusCode).toBe(403);
  });
  it('rejects a project outside the roots and a relative project', async () => {
    expect((await get(`/api/files/tree?project=${encodeURIComponent('/etc')}`)).statusCode).toBe(403);
    expect((await get('/api/files/tree?project=etc')).statusCode).toBe(400);
  });
  it('rejects writes through a symlinked directory', async () => {
    const r = await app.inject({ method: 'PUT', url: '/api/files/write', payload: { project: proj, path: 'escape/new.txt', content: 'x', baseMtime: null } });
    expect(r.statusCode).toBe(403);
    expect(fs.existsSync(path.join(outside, 'new.txt'))).toBe(false);
  });
  it('allows an absolute path inside the project', async () => {
    const r = await get(`/api/files/read?${q(path.join(proj, 'a.txt'))}`);
    expect(r.statusCode).toBe(200);
  });
});

describe('tree and read', () => {
  it('lists dirs first and hides .git and node_modules unless all=1', async () => {
    const names = (await get(`/api/files/tree?${q('')}`)).json().entries.map((e: { name: string }) => e.name);
    expect(names.indexOf('src')).toBeLessThan(names.indexOf('a.txt'));
    expect(names).not.toContain('.git'); expect(names).not.toContain('node_modules');
    const all = (await get(`/api/files/tree?${q('', '&all=1')}`)).json().entries.map((e: { name: string }) => e.name);
    expect(all).toContain('.git'); expect(all).toContain('node_modules');
  });
  it('reads text, flags binary and too-large files', async () => {
    const t = (await get(`/api/files/read?${q('src/x.ts')}`)).json();
    expect(t).toMatchObject({ content: 'export const x = 1;\n', binary: false, language: 'typescript' });
    fs.writeFileSync(path.join(proj, 'b.bin'), Buffer.from([1, 0, 2, 0]));
    expect((await get(`/api/files/read?${q('b.bin')}`)).json()).toMatchObject({ binary: true, content: '' });
    fs.writeFileSync(path.join(proj, 'big.txt'), 'x'.repeat(2 * 1024 * 1024 + 1));
    expect((await get(`/api/files/read?${q('big.txt')}`)).json()).toMatchObject({ tooLarge: true, content: '' });
    fs.rmSync(path.join(proj, 'b.bin')); fs.rmSync(path.join(proj, 'big.txt'));
  });
});

describe('write', () => {
  const put = (body: Record<string, unknown>) => app.inject({ method: 'PUT', url: '/api/files/write', payload: { project: proj, ...body } });
  it('saves with the right baseMtime and 409s when the file changed', async () => {
    const { mtime } = (await get(`/api/files/read?${q('a.txt')}`)).json();
    const ok = await put({ path: 'a.txt', content: 'one\ntwo\nthree\n', baseMtime: mtime });
    expect(ok.statusCode).toBe(200);
    expect(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8')).toBe('one\ntwo\nthree\n');
    const stale = await put({ path: 'a.txt', content: 'stale', baseMtime: mtime - 5000 });
    expect(stale.statusCode).toBe(409);
    expect(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8')).toBe('one\ntwo\nthree\n');
    expect((await put({ path: 'a.txt', content: 'forced', baseMtime: mtime - 5000, force: true })).statusCode).toBe(200);
    fs.writeFileSync(path.join(proj, 'a.txt'), 'one\ntwo\n');
  });
  it('creates new files with normal permissions and refuses .git', async () => {
    expect((await put({ path: 'fresh.txt', content: 'hi', baseMtime: null })).statusCode).toBe(200);
    expect(fs.statSync(path.join(proj, 'fresh.txt')).mode & 0o777).toBe(0o644);
    fs.rmSync(path.join(proj, 'fresh.txt'));
    expect((await put({ path: '.git/config', content: 'x', baseMtime: 0 })).statusCode).toBe(403);
    expect((await put({ path: '.git/hooks/pre-commit', content: 'x', baseMtime: null })).statusCode).toBe(403);
  });
});

describe('git', () => {
  it('parses porcelain -z status including renames', async () => {
    git('mv', 'old-name.txt', 'new-name.txt');
    fs.writeFileSync(path.join(proj, 'untracked.txt'), 'u');
    fs.appendFileSync(path.join(proj, 'a.txt'), 'three\n');
    const s = (await get(`/api/git/status?project=${encodeURIComponent(proj)}`)).json();
    expect(s.branch).toBe('main');
    const by = Object.fromEntries(s.files.map((f: { path: string }) => [f.path, f]));
    expect(by['new-name.txt']).toMatchObject({ index: 'R', from: 'old-name.txt' });
    expect(by['untracked.txt']).toMatchObject({ index: '?', worktree: '?' });
    expect(by['a.txt']).toMatchObject({ index: '', worktree: 'M' });
  });
  it('parseStatus handles branch headers', () => {
    const s = parseStatus('## main...origin/main [ahead 2, behind 1]\0 M f\0R  new\0old\0');
    expect(s).toMatchObject({ branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1 });
    expect(s.files).toEqual([{ path: 'f', index: '', worktree: 'M' }, { path: 'new', index: 'R', worktree: '', from: 'old' }]);
    expect(parseStatus('## No commits yet on dev\0').branch).toBe('dev');
  });
  it('diffs: new file has empty original; modified file compares index to worktree; staged compares HEAD to index', async () => {
    const n = (await get(`/api/git/diff?${q('untracked.txt')}`)).json();
    expect(n).toMatchObject({ original: '', modified: 'u' });
    const m = (await get(`/api/git/diff?${q('a.txt')}`)).json();
    expect(m).toMatchObject({ original: 'one\ntwo\n', modified: 'one\ntwo\nthree\n' });
    const r = (await get(`/api/git/diff?${q('new-name.txt', '&staged=1&from=old-name.txt')}`)).json();
    expect(r.original).toContain('rename me'); expect(r.modified).toContain('rename me');
    expect((await get(`/api/git/diff?${q('../secret/pw.txt')}`)).statusCode).toBe(403);
  });
  it('log, show and branches work, and show validates the hash', async () => {
    git('add', '-A'); git('commit', '-q', '-m', 'second: rename and edit');
    const log = (await get(`/api/git/log?project=${encodeURIComponent(proj)}&limit=5`)).json().commits;
    expect(log.map((c: { subject: string }) => c.subject)).toEqual(['second: rename and edit', 'first commit']);
    const show = (await get(`/api/git/show?project=${encodeURIComponent(proj)}&hash=${log[0].hash}`)).json();
    expect(show.files.map((f: { status: string; path: string }) => `${f.status}:${f.path}`)).toContain('R:new-name.txt');
    const d = (await get(`/api/git/diff?${q('a.txt', `&hash=${log[0].hash}`)}`)).json();
    expect(d).toMatchObject({ original: 'one\ntwo\n', modified: 'one\ntwo\nthree\n' });
    const root = (await get(`/api/git/show?project=${encodeURIComponent(proj)}&hash=${log[1].hash}`)).json();
    expect(root.files.length).toBeGreaterThan(0);
    expect((await get(`/api/git/show?project=${encodeURIComponent(proj)}&hash=--output=x`)).statusCode).toBe(400);
    expect((await get(`/api/git/show?project=${encodeURIComponent(proj)}&hash=-abcd`)).statusCode).toBe(400);
    expect((await get(`/api/git/diff?${q('a.txt', '&hash=--help')}`)).statusCode).toBe(400);
    const b = (await get(`/api/git/branches?project=${encodeURIComponent(proj)}`)).json();
    expect(b.current).toBe('main');
  });
  it('does not execute repo-configured code', async () => {
    const marker = path.join(tmp, 'pwned');
    git('config', 'core.fsmonitor', `touch ${marker}`);
    await get(`/api/git/status?project=${encodeURIComponent(proj)}`);
    expect(fs.existsSync(marker)).toBe(false);
  });
});
