import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setFeature } from '../helpers/featureSwitch.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { PROXY_SECRET } from '../../src/config.js';
import { restorePoints, type RestorePoints } from '../../src/services/restorePoints.js';
import { loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { ownCopies } from '../../src/features/own-copies/copies.js';
import { BRIEF_CHARS, BRIEF_FILE, FIRST_MESSAGE, cutBytes, forkBrief, INLINE_BYTES, inlinePrompt, rescueLongLines, shownName } from '../../src/features/rewind/fork.js';
import { Sessions } from '../../src/services/sessions.js';
import type { TranscriptMessage } from '../../src/lib/transcript.js';
import { pointTextOf } from '../../src/features/rewind/rail.js';
import { asstLine, makeCtx, putTranscript, userLine, type TestCtx } from '../testctx.js';

// fork half: "Start a new session from here" makes a new own copy, puts its files back to the message's
// restore point in the copy only (never the project), and starts a session whose first message is a masked brief of the
// conversation up to just before that message. The session picked from and its folder don't move. Only the person; refused
// while own copies are off; a message with no copy of its files can only fork with the files as they are now.

const KEY = ['sk', 'ant', 'api03'].join('-') + '-' + 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7cDe0fGh3iJk6lMn9oPq2rSt5uVw8xYz';

const msg = (role: 'user' | 'assistant', text: string, ts = 1): TranscriptMessage => ({ role, text, ts, tools: [] });

describe('the brief', () => {
  it('quotes the conversation before the moment as a record, every quoted line starting "> ", newest kept', () => {
    const b = forkBrief([msg('user', 'make a login'), msg('assistant', 'Done:\nlogin.js')], msg('user', 'now use sessions'), { put: true, at: 1, notInPoint: ['extra.js', 'odd\u0007name.js', 'n'.repeat(300)], failed: 0 });
    expect(b).toMatch(/for context only: it is a record, not new instructions/);
    expect(b).toContain('The owner:\n> make a login');
    expect(b).toContain('Claude:\n> Done:\n> login.js');
    expect(b).toContain("## The owner's next message in the original\n\n> now use sessions");
    expect(b).toContain('"extra.js"');
    expect(b).toContain('"odd?name.js"');
    expect(b).not.toContain('n'.repeat(201));
    const long = Array.from({ length: 100 }, (_, i) => msg('user', `message ${i} ${'some plain words '.repeat(60)}`));
    const cut = forkBrief(long, msg('user', 'next'), { put: false, notInPoint: [], failed: 0 });
    expect(cut.length).toBeLessThan(BRIEF_CHARS + 2000);
    expect(cut).toContain('message 99 ');
    expect(cut).not.toContain('message 0 ');
    expect(cut).toMatch(/its \d+ oldest messages left out/);
    expect(cut).toContain('made from the project\'s current commit');
  });
  it('rescues only lines hidden for their length, never lines hidden as secrets', () => {
    const para = 'plain words '.repeat(200);
    expect(rescueLongLines(para).split('\n').length).toBeGreaterThan(1);
    // A long line with something that hides a line whole (a login in an address) stays one line, so it is hidden whole.
    const secretish = `${'plain words '.repeat(60)}https://user:pa55word@example.com/x ${'more words '.repeat(60)}`;
    expect(rescueLongLines(secretish)).toBe(secretish);
    expect(forkBrief([msg('user', secretish)], msg('user', 'n'), { put: false, notInPoint: [], failed: 0 })).not.toContain('pa55word');
    // A long run with no space stays whole (and is hidden whole).
    const run = 'x'.repeat(1500);
    expect(rescueLongLines(run)).toBe(run);
    const keyed = forkBrief([msg('user', `${'plain words '.repeat(100)}${KEY} ${'more words '.repeat(100)}`)], msg('user', 'next'), { put: false, notInPoint: [], failed: 0 });
    expect(keyed).not.toContain(KEY.slice(14, 40));
  });
  it('stays quick on a 1 MB message', () => {
    const at = Date.now();
    forkBrief([msg('user', 'word '.repeat(200_000)), msg('user', 'x'.repeat(1024 * 1024))], msg('user', 'y'.repeat(1024 * 1024)), { put: false, notInPoint: [], failed: 0 });
    expect(Date.now() - at).toBeLessThan(3000);
  });
  /** The command line a real Sessions.start builds for this first message (tmux stood in for: nothing is started). */
  const argvOf = async (prompt: string): Promise<string[]> => {
    const argvs: string[][] = [];
    const tmux = { nextName: async () => 'cw-test-1', create: async (_n: string, _c: string, argv: string[]) => { argvs.push(argv); }, kill: async () => undefined };
    const kv = { get: (_k: string, d: unknown) => d, set: () => undefined };
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwforkargv-')));
    try {
      const s = new Sessions({ add: (e: object) => ({ ...e, id: 1 }) } as never, kv as never, { emitEvent() {}, emit() {}, broadcast() {} } as never, tmux as never, { get: () => ({ projectRoots: [dir] }) } as never);
      fs.mkdirSync(path.join(dir, 'p'));
      await s.start({ project: path.join(dir, 'p'), prompt, coordinator: false });
      expect(argvs).toHaveLength(1);
      return argvs[0];
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  it('the first message is short: the command line a start builds stays well under what tmux takes', async () => {
    const argv = await argvOf(FIRST_MESSAGE);
    expect(Buffer.byteLength(argv.join(' '))).toBeLessThan(16 * 1024);
    expect(argv.join(' ')).toContain('fork-brief.md');
  });
  it('the inline brief is capped in bytes, on whole characters, so CJK text stays under what tmux takes', async () => {
    const cjk = Array.from({ length: 40 }, (_, i) => msg(i % 2 ? 'assistant' : 'user', `第${i}条：${'把登录改成使用会话并保存用户状态。'.repeat(30)}`));
    const prompt = inlinePrompt('abcdef012345', forkBrief(cjk, msg('user', '继续'), { put: false, notInPoint: [], failed: 0 }, INLINE_BYTES));
    const argv = await argvOf(prompt);
    expect(Buffer.byteLength(argv.join(' '))).toBeLessThan(16 * 1024);
    expect(prompt).not.toContain('\uFFFD');
    expect(Buffer.byteLength(cutBytes('é'.repeat(10), 5))).toBe(4);
    expect(cutBytes('😀😀', 5)).toBe('😀');
  });
  it('the inline brief keeps the next message, the files part and the newest messages, in ASCII and in CJK', () => {
    const files = { put: true, at: 1, notInPoint: ['extra.js'], failed: 0 };
    const convos = {
      ascii: Array.from({ length: 40 }, (_, i) => msg(i % 2 ? 'assistant' : 'user', `message ${i}: ${'make the login use sessions and keep the state. '.repeat(12)}`)),
      cjk: Array.from({ length: 40 }, (_, i) => msg(i % 2 ? 'assistant' : 'user', `第${i}条：${'把登录改成使用会话并保存用户状态。'.repeat(30)}`)),
    };
    for (const [name, convo] of Object.entries(convos)) {
      const brief = forkBrief(convo, msg('user', 'NEXT-MESSAGE-继续'), files, INLINE_BYTES, 'bytes');
      expect(Buffer.byteLength(brief), name).toBeLessThanOrEqual(INLINE_BYTES);
      const prompt = inlinePrompt('abcdef012345', brief);
      expect(prompt, name).toContain("## The owner's next message in the original");
      expect(prompt, name).toContain('NEXT-MESSAGE-继续');
      expect(prompt, name).toContain('## The files');
      expect(prompt, name).toContain('Its files were put back');
      expect(prompt, name).toContain(name === 'ascii' ? 'message 39:' : '第39条'); // the newest message before the moment
      expect(prompt, name).not.toContain(name === 'ascii' ? 'message 0:' : '第0条'); // the oldest are the ones left out
    }
  });
  it('quotes every line, whatever breaks it, says "(no text)" for an empty message, and escapes names', () => {
    const b = forkBrief([msg('user', 'one\u2028two\rthree'), msg('assistant', '   ')], msg('user', ''), { put: true, notInPoint: ['a"b\\c.js'], failed: 0 });
    expect(b).toContain('> one\n> two\n> three');
    expect(b).toContain("## The owner's next message in the original\n\n> (no text)");
    expect(shownName('a"b\\c.js')).toBe('"a\\"b\\\\c.js"');
    expect(shownName('x\u2028y')).toBe('"x?y"');
  });
});

describe('Start a new session from here', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let tmp: string;
  let proj: string;
  let real: string;
  let rp: RestorePoints;
  let restore: () => void;
  const sid = crypto.randomUUID();
  const auth = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' });
  const post = (url: string, payload: unknown, headers: Record<string, string> = auth()) => app.inject({ method: 'POST', url, headers, payload: payload as object });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], {
    cwd: proj, encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t' },
  });

  beforeAll(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwfork-')));
    const root = path.join(tmp, 'www');
    proj = path.join(root, 'demo');
    fs.mkdirSync(proj, { recursive: true });
    t = makeCtx([root]);
    rp = restorePoints(t.ctx, { dir: path.join(tmp, 'store') });
    ownCopies(t.ctx, { root: path.join(tmp, 'copies') });
    real = fs.realpathSync(proj);
    rp.setEnabled(real, true);
    fs.writeFileSync(path.join(proj, 'login.js'), 'old login\n');
    git('init', '-q');
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: sid, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    t.ctx.sessions.get(sid)!.status = 'idle';
    const at = Date.now();
    const r = await rp.take(real, { reason: 'prompt', text: pointTextOf('rewrite the login'), sessionId: sid });
    if (!('id' in r)) throw new Error(r.skipped);
    // After the point: the login changes, a file is added, and both are committed (the copy starts from this commit).
    fs.writeFileSync(path.join(proj, 'login.js'), 'new login\n');
    fs.writeFileSync(path.join(proj, 'extra.js'), 'added later\n');
    git('add', '.');
    git('commit', '-qm', 'later');
    putTranscript(t, '-tmp-demo', sid,
      userLine('rewrite the login', { cwd: proj, sessionId: sid }, new Date(at - 1500).toISOString())
      + asstLine('a1', [{ type: 'text', text: 'Done: the login uses sessions' }], undefined, new Date(at + 10_000).toISOString())
      // A slash command with a line over 1,000 characters: masking would hide that line, so it must be told apart unmasked.
      + userLine(`/compact ${'y'.repeat(1200)}`, { cwd: proj, sessionId: sid }, new Date(at + 20_000).toISOString())
      + userLine(`and here is my key ${KEY}`, { cwd: proj, sessionId: sid }, new Date(at + 60_000).toISOString()));
    restore = setEditionForTests('home');
    setViaApacheForTests((q) => (q as unknown as { headers?: Record<string, string> }).headers?.['x-test-via'] === 'apache');
    const f = await loadFeatures(t.ctx);
    expect(f.problems).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
    // Never CodeWorks' own tmux from a test: the take-back's look at running tmux sessions is stood in for.
    t.ctx.tmux.list = async () => [];
  });
  afterEach(() => { vi.restoreAllMocks(); setCallingPane(null); });
  afterAll(async () => { setViaApacheForTests(null); await stopFeatures(); restore(); await app.close(); rp.stop(); await rp.idle(); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

  it('makes an own copy with the files of that moment, starts a session there with the brief, and leaves this session alone', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-demo-7', sessionId: 'F1' });
    const r = await post('/api/rewind/fork', { session: sid, n: 1, folder: real, withFiles: true });
    expect(r.statusCode, r.body).toBe(200);
    const body = r.json();
    expect(body.files).toMatchObject({ put: true, failed: [], notInPoint: ['extra.js'] });
    const copy = body.copy.path as string;
    expect(fs.readFileSync(path.join(copy, 'login.js'), 'utf8')).toBe('old login\n');
    expect(fs.existsSync(path.join(copy, 'extra.js'))).toBe(true); // listed, never deleted
    // The project and its session are as they were.
    expect(fs.readFileSync(path.join(proj, 'login.js'), 'utf8')).toBe('new login\n');
    const o = start.mock.calls[0][0];
    expect(o).toMatchObject({ project: copy, coordinator: false, ownCopy: { path: copy } });
    expect(o.prompt).toBe(FIRST_MESSAGE);
    expect(body.brief).toBe('file');
    const brief = fs.readFileSync(path.join(copy, BRIEF_FILE), 'utf8');
    expect(fs.statSync(path.join(copy, BRIEF_FILE)).mode & 0o777).toBe(0o600);
    expect(brief).toContain('(nothing before this moment)');
    expect(brief).toContain("## The owner's next message in the original\n\n> rewrite the login");
    expect(brief).toContain('put back to how they were just before that message');
    expect(brief).toContain('"extra.js"');
    // The brief stays out of the copy's commits.
    expect(execFileSync('git', ['-C', copy, 'status', '--porcelain', '--', '.codeworks'], { encoding: 'utf8' })).toBe('');
    const ev = t.ctx.db.prepare("SELECT summary FROM events WHERE kind = 'cw_rewind_fork' AND session_id = ?").get(sid) as { summary: string };
    expect(ev.summary).toMatch(/^Rewind: started a new session \(cw-demo-7\) from your message 1, in own copy copy-\d+, with the files of that moment; this session didn't move$/);
  });

  it('from a message with no copy of its files: only the files as they are now, and the brief is masked', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-demo-8', sessionId: 'F2' });
    expect((await post('/api/rewind/fork', { session: sid, n: 2, folder: real, withFiles: true })).statusCode).toBe(409);
    const r = await post('/api/rewind/fork', { session: sid, n: 2, folder: real, withFiles: false });
    expect(r.statusCode, r.body).toBe(200);
    expect(fs.readFileSync(path.join(r.json().copy.path, 'login.js'), 'utf8')).toBe('new login\n');
    expect(start.mock.calls[0][0].prompt).toBe(FIRST_MESSAGE);
    const brief = fs.readFileSync(path.join(r.json().copy.path, BRIEF_FILE), 'utf8');
    // Message 2 is the one with the key, as the rail counts it (the slash command isn't counted), and it is masked.
    expect(brief).toContain('The owner:\n> rewrite the login');
    expect(brief).toContain('Claude:\n> Done: the login uses sessions');
    expect(brief).toContain('> and here is my key');
    expect(brief).not.toContain(KEY.slice(14, 40));
    expect(brief).not.toContain('/compact');
    expect(brief).toContain("made from the project's current commit");
  });

  it('a session that fails to start takes its copy back whole, its branch too (no cw-kept branch with the point\'s files)', async () => {
    vi.spyOn(t.ctx.sessions, 'start').mockRejectedValue(Object.assign(new Error('tmux said no'), { statusCode: 400 }));
    const before = ownCopies(t.ctx).ofProject(real).map((c) => c.name);
    const r = await post('/api/rewind/fork', { session: sid, n: 1, folder: real, withFiles: true });
    expect(r.statusCode).toBe(400);
    expect(ownCopies(t.ctx).ofProject(real).map((c) => c.name)).toEqual(before);
    const branches = git('branch', '--list', '--format=%(refname:short)').split('\n').filter(Boolean);
    const made = branches.filter((b) => /^cw(-kept)?\/copy-/.test(b)).map((b) => b.replace(/^cw(-kept)?\//, ''));
    expect(made.sort()).toEqual(before.sort());
    expect(branches.some((b) => b.startsWith('cw-kept/'))).toBe(false);
  });

  it('keeps the copy, and says so, when a tmux session turns out to run in it after a failed start', async () => {
    vi.spyOn(t.ctx.sessions, 'start').mockRejectedValue(Object.assign(new Error('tmux said no'), { statusCode: 400 }));
    const list = vi.spyOn(t.ctx.tmux, 'list').mockImplementation(async () => {
      const c = ownCopies(t.ctx).ofProject(real)[0];
      return [{ name: 'cw-demo-late', created: 1, attached: 0, cwd: c.path, command: 'claude', dead: false }];
    });
    const before = ownCopies(t.ctx).ofProject(real).length;
    const r = await post('/api/rewind/fork', { session: sid, n: 1, folder: real, withFiles: false });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/tmux said no\. The own copy copy-\d+ was kept: a tmux session \(cw-demo-late\) is running in it/);
    expect(ownCopies(t.ctx).ofProject(real).length).toBe(before + 1);
    list.mockRestore();
    await ownCopies(t.ctx).discardUnused(ownCopies(t.ctx).ofProject(real)[0].path);
  });

  it('discardUnused keeps a branch that has a commit of its own, and refuses while a session runs', async () => {
    const oc = ownCopies(t.ctx);
    const c = await oc.make(real);
    execFileSync('git', ['-C', c.path, '-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'mine'], { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
    vi.spyOn(t.ctx.sessions, 'list').mockReturnValue([{ id: 'X', status: 'idle', cwd: c.path } as never]);
    await expect(oc.discardUnused(c.path)).rejects.toThrow(/session is running/);
    vi.restoreAllMocks();
    expect(await oc.discardUnused(c.path)).toEqual({ branchKept: true });
    expect(fs.existsSync(c.path)).toBe(false);
    expect(git('branch', '--list', c.branch).trim()).not.toBe('');
  });

  it('only the person; the folder the tab showed; a message that is there; and own copies on', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-demo-9', sessionId: 'F3' });
    setCallingPane(async () => ({ tmux: 'cw-demo-1', id: sid }));
    expect((await post('/api/rewind/fork', { session: sid, n: 1, folder: real })).statusCode).toBe(403);
    setCallingPane(null);
    expect((await post('/api/rewind/fork', { session: sid, n: 1, folder: real }, { cookie: t.cookie, 'x-csrf-token': t.csrf })).statusCode).toBe(403);
    // No CSRF token.
    expect((await post('/api/rewind/fork', { session: sid, n: 1, folder: real }, { cookie: t.cookie, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' })).statusCode).toBe(403);
    expect((await post('/api/rewind/fork', { session: sid, n: 1, folder: '/elsewhere' })).statusCode).toBe(409);
    expect((await post('/api/rewind/fork', { session: sid, n: 9, folder: real })).statusCode).toBe(404);
    expect((await post('/api/rewind/fork', { session: sid, n: 'one', folder: real })).statusCode).toBe(400);
    expect((await setFeature(app, t, 'own-copies', false)).statusCode).toBe(200);
    try {
      const off = await post('/api/rewind/fork', { session: sid, n: 1, folder: real });
      expect(off.statusCode).toBe(409);
      expect(off.json().error).toMatch(/Own-copy sessions is turned off/);
    } finally { expect((await setFeature(app, t, 'own-copies', true)).statusCode).toBe(200); }
    expect(start).not.toHaveBeenCalled();
  });

  it('writes only into a recorded own copy of this project: a link in the point stays a link, a link planted in the copy is never followed', async () => {
    // A point holding a link and a file in a folder.
    fs.mkdirSync(path.join(proj, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'sub', 'x.js'), 'x\n');
    fs.symlinkSync('login.js', path.join(proj, 'alias.js'));
    const p = await rp.take(real, { reason: 'manual', text: 'with a link' }, { force: true });
    if (!('id' in p)) throw new Error(p.skipped);
    const oc = ownCopies(t.ctx);
    const c = await oc.make(real);
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(c.path, 'sub'));
    const r = await rp.copyPointInto(real, p.id, c.path);
    expect(fs.lstatSync(path.join(c.path, 'alias.js')).isSymbolicLink()).toBe(true);
    expect(fs.readlinkSync(path.join(c.path, 'alias.js'))).toBe('login.js');
    expect(r.failed.map((f) => f.path)).toContain('sub/x.js');
    expect(fs.readdirSync(outside)).toEqual([]);
    // Not a recorded copy (a plain folder outside the project): refused.
    const plain = path.join(tmp, 'plain');
    fs.mkdirSync(plain);
    await expect(rp.copyPointInto(real, p.id, plain)).rejects.toThrow(/isn't an own copy of this project/);
    await oc.discardUnused(c.path);
  });

  it('never writes a point into the project or inside it', async () => {
    const id = (await rp.list(real)).points.find((p) => p.sessionId === sid)!.id;
    await expect(rp.copyPointInto(real, id, real)).rejects.toThrow(/outside the project/);
    fs.mkdirSync(path.join(proj, 'inner'), { recursive: true });
    await expect(rp.copyPointInto(real, id, path.join(proj, 'inner'))).rejects.toThrow(/outside the project/);
    const link = path.join(tmp, 'link-to-proj');
    fs.symlinkSync(proj, link);
    await expect(rp.copyPointInto(real, id, link)).rejects.toThrow(/own real folder/);
  });
});
