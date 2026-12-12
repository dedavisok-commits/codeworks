import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { featureOn, loadFeatures, stopFeatures, startFeatureServices } from '../../src/features/loader.js';
import { feature } from '../../src/features/session-programs/index.js';
import { setSignalForTests } from '../../src/features/session-programs/routes.js';
import { HZ, MAX_CMDLINE, kindOf, maskArgs, readNode, readTree, type ProcNode } from '../../src/features/session-programs/procs.js';
import { SILENT_MIN_SEC, Watcher } from '../../src/features/session-programs/watch.js';
import { FORCE_WINDOW_MS, sharedReason, stopProgram, type SharedRules, type StopDeps } from '../../src/features/session-programs/stop.js';
import { browserHeaders, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// A session's programs: the /proc readings on a fake /proc folder, the badges, every refusal before a signal (with a fake
// kill: nothing here signals a real process), the routes and the off state.
const MIN = 60;

/** A fake /proc: pid → fields. */
interface Fake { pid: number; ppid: number; comm: string; cmd: string; state?: string; ticks?: number; start?: number; uid?: number; rss?: number; rchar?: number; wchar?: number; kids?: number[]; noIo?: boolean }
function fakeProc(root: string, procs: Fake[], uptime = 100_000) {
  fs.writeFileSync(path.join(root, 'uptime'), `${uptime}.00 1.00\n`);
  for (const p of procs) {
    const d = path.join(root, String(p.pid));
    fs.mkdirSync(path.join(d, 'task', String(p.pid)), { recursive: true });
    // pid (comm) state ppid pgrp session tty tpgid flags minflt cminflt majflt cmajflt utime stime cutime cstime priority nice threads itreal start
    const f = [p.state ?? 'S', p.ppid, 1, 1, 0, 0, 0, 0, 0, 0, 0, p.ticks ?? 0, 0, 0, 0, 20, 0, 1, 0, p.start ?? 1000];
    fs.writeFileSync(path.join(d, 'stat'), `${p.pid} (${p.comm}) ${f.join(' ')} 0 0\n`);
    fs.writeFileSync(path.join(d, 'status'), `Name:\t${p.comm}\nUid:\t${p.uid ?? 1000}\t${p.uid ?? 1000}\t${p.uid ?? 1000}\t${p.uid ?? 1000}\nVmRSS:\t${p.rss ?? 2048} kB\n`);
    fs.writeFileSync(path.join(d, 'cmdline'), p.cmd.split(' ').join('\0') + '\0');
    if (!p.noIo) fs.writeFileSync(path.join(d, 'io'), `rchar: ${p.rchar ?? 10}\nwchar: ${p.wchar ?? 20}\n`);
    fs.writeFileSync(path.join(d, 'task', String(p.pid), 'children'), (p.kids ?? []).join(' '));
  }
}

describe('reading a tree from /proc', () => {
  let dir = '';
  afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = ''; });
  const mk = (procs: Fake[]) => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwsp-')); fakeProc(dir, procs); return dir; };

  it('reads the pane, its programs and their facts, root first, parents linked', () => {
    const proc = mk([
      { pid: 100, ppid: 1, comm: 'claude', cmd: 'claude --resume', kids: [200, 300], start: 90_000 * HZ },
      { pid: 200, ppid: 100, comm: 'node', cmd: 'node build.js --token=abcd1234efgh5678ijkl9012mnop3456', state: 'R', ticks: 5000, rss: 51_200, start: 99_000 * HZ, kids: [400] },
      { pid: 300, ppid: 100, comm: 'sleep', cmd: 'sleep 99', start: 99_900 * HZ },
      { pid: 400, ppid: 200, comm: 'cc1', cmd: 'cc1 -O2', start: 99_500 * HZ },
    ]);
    const t = readTree(100, proc);
    expect(t.map((n) => n.pid)).toEqual([100, 200, 300, 400]);
    expect(t[0]).toMatchObject({ kind: 'terminal', comm: 'claude' });
    expect(t[1]).toMatchObject({ ppid: 100, state: 'R', rssKb: 51_200, ticks: 5000, uid: 1000, elapsedSec: 1000, rchar: 10, wchar: 20, kind: 'program' });
    expect(t[1].cmd).not.toContain('abcd1234efgh5678ijkl9012mnop3456'); // secrets are masked
    expect(t[3].ppid).toBe(200);
  });
  it('a process that is gone or unreadable is left out; an unreadable io file is null, not a failure', () => {
    const proc = mk([
      { pid: 100, ppid: 1, comm: 'claude', cmd: 'claude', kids: [200, 201] },
      { pid: 200, ppid: 100, comm: 'a', cmd: 'a', noIo: true },
    ]); // 201 has no folder at all
    const t = readTree(100, proc);
    expect(t.map((n) => n.pid)).toEqual([100, 200]);
    expect(t[1].rchar).toBeNull();
    expect(readNode(999, false, 1, proc)).toBeNull();
    fs.writeFileSync(path.join(proc, '200', 'stat'), 'garbage');
    expect(readTree(100, proc).map((n) => n.pid)).toEqual([100]);
  });
  it('a loop in the parent links, or a huge tree, cannot run away', () => {
    const procs: Fake[] = [{ pid: 100, ppid: 1, comm: 'c', cmd: 'c', kids: [101] }, { pid: 101, ppid: 100, comm: 'c', cmd: 'c', kids: [100, 101] }];
    expect(readTree(100, mk(procs)).map((n) => n.pid)).toEqual([100, 101]);
  });
  it('the user id counts only when real, effective, saved and filesystem ids are all the same', () => {
    const proc = mk([{ pid: 100, ppid: 1, comm: 'a', cmd: 'a' }]);
    expect(readNode(100, true, 1, proc)!.uid).toBe(1000);
    fs.writeFileSync(path.join(proc, '100', 'status'), 'Name:\ta\nUid:\t1000\t0\t1000\t1000\nVmRSS:\t1 kB\n');
    expect(readNode(100, true, 1, proc)!.uid).toBeNull(); // a setuid program
    fs.writeFileSync(path.join(proc, '100', 'status'), 'Name:\ta\nUid:\t1000\t1000\t1000\t0\n');
    expect(readNode(100, true, 1, proc)!.uid).toBeNull();
  });
  it('hides the prompt after claude -p / --print and the values after openssl -k / -pass', () => {
    expect(maskArgs('claude -p summarise my secret plans for the bank')).toBe('claude -p ••••');
    expect(maskArgs('claude --model x --print what is in the vault')).toBe('claude --model x --print ••••');
    expect(maskArgs('claude --resume')).toBe('claude --resume');
    expect(maskArgs('openssl enc -aes-256-cbc -k hunter2 -in a')).toBe('openssl enc -aes-256-cbc -k ••••  -in a'.replace('••••  ', '•••• '));
    expect(maskArgs('openssl x509 -passin pass:abc -out b')).toBe('openssl x509 -passin ••••  -out b'.replace('••••  ', '•••• '));
    expect(maskArgs('openssl x509 -pass=env:PW')).toBe('openssl x509 -pass=••••');
    expect(maskArgs('opensslish -k x')).toBe('opensslish -k x');
    const t0 = performance.now();
    maskArgs(`claude ${'x '.repeat(500)}`);
    expect(performance.now() - t0).toBeLessThan(200);
  });
  it('recognises programs that look like Claude\'s own tools', () => {
    expect(kindOf('npx -y @modelcontextprotocol/server-filesystem /x', false)).toBe('tool');
    expect(kindOf('node /home/u/.claude/plugins/cache/x/monitor.js', false)).toBe('tool');
    expect(kindOf('typescript-language-server --stdio', false)).toBe('tool');
    expect(kindOf('pyright-langserver --stdio', false)).toBe('tool');
    expect(kindOf('node build.js', false)).toBe('program');
    expect(kindOf('anything', true)).toBe('terminal');
  });
  it('a long command line is cut for show, kept whole for the checks, and a 1 MB command line is quick', () => {
    const proc = mk([{ pid: 100, ppid: 1, comm: 'c', cmd: 'x '.repeat(1000) }]);
    fs.writeFileSync(path.join(proc, '100', 'cmdline'), 'a'.repeat(1_000_000));
    const t0 = performance.now();
    const n = readNode(100, true, 1, proc)!;
    expect(n.cmd.length).toBeLessThanOrEqual(240);
    expect(n.args.length).toBe(1_000_000);
    expect(sharedReason(n, { self: [], deskPrefix: 'auto-', deskFolders: [] })).toBeNull();
    expect(performance.now() - t0).toBeLessThan(500);
  });
  it('an always-on name after a long argument is still seen by the stop checks', () => {
    const proc = mk([{ pid: 100, ppid: 1, comm: 'claude', cmd: `claude --append-system-prompt ${'w'.repeat(5000)} -n auto-nightly-report` }]);
    const n = readNode(100, false, 1, proc)!;
    expect(sharedReason(n, { self: [], deskPrefix: 'auto-', deskFolders: [] })).toMatch(/always-on/);
  });
  it('a command line longer than CodeWorks reads is marked cut and never stoppable, not checked on its start alone', () => {
    const proc = mk([{ pid: 100, ppid: 1, comm: 'c', cmd: 'x' }]);
    fs.writeFileSync(path.join(proc, '100', 'cmdline'), 'a'.repeat(MAX_CMDLINE + 10));
    const n = readNode(100, false, 1, proc)!;
    expect(n.argsCut).toBe(true);
    expect(n.args.length).toBe(MAX_CMDLINE);
    expect(sharedReason(n, { self: [], deskPrefix: 'auto-', deskFolders: [] })).toMatch(/longer than CodeWorks reads/);
    // Exactly at the limit is whole.
    fs.writeFileSync(path.join(proc, '100', 'cmdline'), 'a'.repeat(MAX_CMDLINE));
    expect(readNode(100, false, 1, proc)!.argsCut).toBeUndefined();
  });
  it('the adb check stays quick on a huge line full of adb words', () => {
    const t0 = performance.now();
    expect(sharedReason({ pid: 5, ppid: 1, start: '1', comm: 'x', cmd: 'x', args: '/adb '.repeat(10_000), state: 'S', uid: 1000, cwd: null, rssKb: 1, ticks: 0, rchar: 0, wchar: 0, elapsedSec: 1, kind: 'program' }, { self: [], deskPrefix: null, deskFolders: [] })).toBeNull();
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe('the badges', () => {
  const node = (o: Partial<ProcNode> = {}): ProcNode => ({ pid: 5, ppid: 1, start: '10', comm: 'node', cmd: 'node x', args: 'node x', state: 'S', uid: 1000, cwd: null, rssKb: 100, ticks: 0, rchar: 1, wchar: 1, elapsedSec: 60, kind: 'program', ...o });
  it('spinning: about a full core for its whole run of at least 10 minutes; a short or lighter one is not', () => {
    const w = new Watcher();
    expect(w.update([node({ elapsedSec: 12 * MIN, ticks: 12 * MIN * HZ * 0.95 })], 0).get(5)?.badge).toMatchObject({ kind: 'spinning', text: expect.stringContaining('12 minutes') });
    expect(w.update([node({ elapsedSec: 5 * MIN, ticks: 5 * MIN * HZ })], 1000).get(5)?.badge).toBeUndefined();
    expect(w.update([node({ elapsedSec: 30 * MIN, ticks: 30 * MIN * HZ * 0.5 })], 2000).get(5)?.badge).toBeUndefined();
  });
  it('silent: only after it was watched for 12 minutes with no CPU, read or write; any change starts the clock again', () => {
    const w = new Watcher();
    let now = 0;
    w.update([node()], now);
    const watch = (untilSec: number, n: ProcNode = node()) => { let last; while (now < untilSec * 1000) { now += 60_000; last = w.update([n], now).get(5)?.badge; } return last; };
    expect(watch(SILENT_MIN_SEC - 60)).toBeUndefined(); // watched, but not long enough
    expect(watch(SILENT_MIN_SEC + 60)).toMatchObject({ kind: 'silent', text: expect.stringContaining('while watched') });
    now += 60_000;
    expect(w.update([node({ wchar: 2 })], now).get(5)?.badge).toBeUndefined(); // wrote something
  });
  it('a program running (state R) is never "silent", and a watch with a long gap does not count', () => {
    const w = new Watcher();
    w.update([node({ state: 'R' })], 0);
    expect(w.update([node({ state: 'R' })], (SILENT_MIN_SEC + 60) * 1000).get(5)?.badge).toBeUndefined();
    const g = new Watcher();
    g.update([node()], 0);
    expect(g.update([node()], (SILENT_MIN_SEC + 60) * 1000).get(5)?.badge).toBeUndefined(); // one reading 13 minutes later: not a watch
  });
  it('CPU share is the change in CPU time over the time between two readings; the terminal never gets a badge', () => {
    const w = new Watcher();
    w.update([node()], 0);
    expect(w.update([node({ ticks: 150 })], 3000).get(5)?.cpu).toBe(50);
    expect(new Watcher().update([node({ kind: 'terminal', elapsedSec: 20 * MIN, ticks: 20 * MIN * HZ })], 0).get(5)?.badge).toBeUndefined();
  });
});

describe('Stop: every refusal comes before a signal', () => {
  const tree = (): ProcNode[] => [
    { pid: 100, ppid: 1, start: '1', comm: 'claude', cmd: 'claude', args: 'claude', state: 'S', uid: 1000, cwd: null, rssKb: 1, ticks: 0, rchar: 0, wchar: 0, elapsedSec: 1, kind: 'terminal' },
    { pid: 200, ppid: 100, start: '50', comm: 'node', cmd: 'node build.js', args: 'node build.js', state: 'R', uid: 1000, cwd: null, rssKb: 1, ticks: 0, rchar: 0, wchar: 0, elapsedSec: 1, kind: 'program' },
    { pid: 210, ppid: 100, start: '60', comm: 'node', cmd: 'npx @modelcontextprotocol/server-x', args: 'npx @modelcontextprotocol/server-x', state: 'S', uid: 1000, cwd: null, rssKb: 1, ticks: 0, rchar: 0, wchar: 0, elapsedSec: 1, kind: 'tool' },
    { pid: 220, ppid: 100, start: '70', comm: 'rootprog', cmd: 'rootprog', args: 'rootprog', state: 'S', uid: 0, cwd: null, rssKb: 1, ticks: 0, rchar: 0, wchar: 0, elapsedSec: 1, kind: 'program' },
    { pid: 230, ppid: 100, start: '80', comm: 'tmux: server', cmd: 'tmux', args: 'tmux', state: 'S', uid: 1000, cwd: null, rssKb: 1, ticks: 0, rchar: 0, wchar: 0, elapsedSec: 1, kind: 'program' },
  ];
  const sent: Array<[number, string]> = [];
  const deps = (o: Partial<StopDeps> = {}, now = { t: 1_000_000 }): StopDeps => ({
    tree, uid: 1000, startNow: (pid) => tree().find((n) => n.pid === pid)?.start ?? '', kill: (pid, sig) => { sent.push([pid, sig]); },
    termSent: new Map(), now: () => now.t, rules: { self: [4242, 4141], deskPrefix: 'auto-', deskFolders: ['/srv/always-on'] }, ...o,
  });
  afterEach(() => { sent.length = 0; });
  const go = (pid: number, start: string, o: { force?: boolean; confirmTool?: boolean } = {}, d = deps()) => stopProgram({ pid, start, force: o.force === true, confirmTool: o.confirmTool === true }, d);

  it('a program in the tree with the start time shown gets SIGTERM', () => {
    expect(go(200, '50')).toMatchObject({ ok: true, signal: 'SIGTERM' });
    expect(sent).toEqual([[200, 'SIGTERM']]);
  });
  it('refuses a program that is not in the tree, a reused process number, the terminal itself, tmux, and another user\'s program', () => {
    expect(go(999, '1')).toMatchObject({ ok: false, status: 404 });
    expect(go(200, '51')).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('different program') });
    expect(go(100, '1')).toMatchObject({ ok: false, status: 403, error: expect.stringContaining('own terminal') });
    expect(go(230, '80')).toMatchObject({ ok: false, status: 403, error: expect.stringContaining('tmux') });
    expect(go(220, '70')).toMatchObject({ ok: false, status: 403, error: expect.stringContaining('same user') });
    expect(sent).toEqual([]);
  });
  it('a tool-like program needs one more yes', () => {
    const r = go(210, '60');
    expect(r).toMatchObject({ ok: false, status: 409, needsConfirm: true });
    expect(sent).toEqual([]);
    expect(go(210, '60', { confirmTool: true })).toMatchObject({ ok: true, signal: 'SIGTERM' });
  });
  it('Force stop only after Stop was sent to this very program, and within ten minutes', () => {
    const now = { t: 1_000_000 };
    const d = deps({}, now);
    expect(go(200, '50', { force: true }, d)).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('Press Stop first') });
    expect(sent).toEqual([]);
    expect(go(200, '50', {}, d).ok).toBe(true);
    now.t += 5000;
    expect(go(200, '50', { force: true }, d)).toMatchObject({ ok: true, signal: 'SIGKILL' });
    now.t += FORCE_WINDOW_MS + 1;
    expect(go(200, '50', { force: true }, d)).toMatchObject({ ok: false, status: 409 });
    expect(sent).toEqual([[200, 'SIGTERM'], [200, 'SIGKILL']]);
    // a Stop on one program is no leave to force another
    const d2 = deps();
    go(200, '50', {}, d2);
    expect(go(210, '60', { force: true, confirmTool: true }, d2)).toMatchObject({ ok: false, status: 409 });
  });
  it('the start time is read once more right before the signal: a program that ended meanwhile is not signalled', () => {
    expect(go(200, '50', {}, deps({ startNow: () => '' }))).toMatchObject({ ok: false, status: 409 });
    expect(go(200, '50', {}, deps({ startNow: () => '999' }))).toMatchObject({ ok: false, status: 409 });
    expect(sent).toEqual([]);
  });
  const withTree = (extra: Partial<ProcNode>, pid = 240): StopDeps => deps({ tree: () => [...tree(), { ...tree()[1], pid, start: '90', ...extra, args: extra.args ?? extra.cmd ?? tree()[1].args }], startNow: (p) => (p === pid ? '90' : tree().find((n) => n.pid === p)?.start ?? '') });
  it('refuses a daemon several sessions share (the adb server), whatever its place in the tree', () => {
    const d = withTree({ comm: 'adb', cmd: '/usr/bin/adb -L tcp:5037 fork-server server --reply-fd 7' });
    expect(go(240, '90', {}, d)).toMatchObject({ ok: false, status: 403, error: expect.stringContaining('adb server') });
    expect(go(240, '90', {}, withTree({ comm: 'adb', cmd: 'adb fork-server server' }))).toMatchObject({ ok: false, status: 403 });
    expect(go(240, '90', {}, withTree({ comm: 'adb', cmd: 'adb devices' }))).toMatchObject({ ok: true }); // a plain adb client is an ordinary program
    expect(sharedReason({ ...tree()[1], args: '/opt/sdk/platform-tools/adb -P 5037 fork-server server' }, deps().rules)).not.toBeNull();
  });
  it('refuses a program of an always-on session: by its --name argument or its working folder; the prefix and folders come from the profile', () => {
    expect(go(240, '90', {}, withTree({ cmd: 'claude -n auto-nightly-report --resume' }))).toMatchObject({ ok: false, status: 403, error: expect.stringContaining('always-on') });
    expect(go(240, '90', {}, withTree({ cmd: 'claude --name=auto-build-watch' }))).toMatchObject({ ok: false, status: 403 });
    expect(go(240, '90', {}, withTree({ cmd: 'node x.js', cwd: '/srv/always-on/report' }))).toMatchObject({ ok: false, status: 403, error: expect.stringContaining("always-on session's folder") });
    expect(go(240, '90', {}, withTree({ cmd: 'node x.js', cwd: '/srv/always-on-other' }))).toMatchObject({ ok: true }); // a different folder with the same start
    expect(go(240, '90', {}, withTree({ cmd: 'claude -n mine' }))).toMatchObject({ ok: true });
    // the shown command hides everything after `claude -p`, but the check sees the whole line
    const printed = (args: string) => withTree({ cmd: 'claude -p ••••', args });
    expect(go(240, '90', {}, printed('claude -p -n auto-nightly-report write the summary'))).toMatchObject({ ok: false, status: 403, error: expect.stringContaining('always-on') });
    expect(go(240, '90', {}, printed('claude --print --name=auto-build-watch check the build'))).toMatchObject({ ok: false, status: 403 });
    expect(go(240, '90', {}, printed('claude -p -n mine something'))).toMatchObject({ ok: true });
    // no prefix and no folders (a clean server): nothing is skipped on this ground
    const none: SharedRules = { self: [], deskPrefix: null, deskFolders: [] };
    expect(sharedReason({ ...tree()[1], args: 'claude -n auto-nightly-report', cwd: '/srv/always-on/report' }, none)).toBeNull();
    expect(sharedReason({ ...tree()[1], args: 'claude -n a.b' }, { ...none, deskPrefix: 'a.b' })).not.toBeNull();
    expect(sharedReason({ ...tree()[1], args: 'claude -n axb' }, { ...none, deskPrefix: 'a.b' })).toBeNull(); // the prefix is text, not a pattern
  });
  it('refuses CodeWorks itself and the program that started it', () => {
    expect(go(4242, '90', {}, withTree({}, 4242))).toMatchObject({ ok: false, status: 403, error: expect.stringContaining('CodeWorks itself') });
    expect(go(4141, '90', {}, withTree({}, 4141))).toMatchObject({ ok: false, status: 403 });
    expect(sent).toEqual([]);
  });
  it('a changed program name is another program; a signal that finds nothing, or is not allowed, is a plain answer', () => {
    expect(go(200, '50', {}, deps())).toMatchObject({ ok: true });
    sent.length = 0;
    expect(stopProgram({ pid: 200, start: '50', comm: 'python', force: false, confirmTool: false }, deps())).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('different program') });
    expect(stopProgram({ pid: 200, start: '50', comm: 'node', force: false, confirmTool: false }, deps())).toMatchObject({ ok: true });
    const gone = deps({ kill: () => { throw Object.assign(new Error('x'), { code: 'ESRCH' }); } });
    expect(go(200, '50', {}, gone)).toMatchObject({ ok: false, status: 409, error: 'It had already ended; nothing was stopped.' });
    const denied = deps({ kill: () => { throw Object.assign(new Error('x'), { code: 'EPERM' }); } });
    expect(go(200, '50', {}, denied)).toMatchObject({ ok: false, status: 403 });
    expect(gone.termSent.size).toBe(0); // a Stop that did not happen opens no Force stop
  });
  it('the table of Stop presses stays small', () => {
    const d = deps();
    for (let i = 0; i < 300; i++) d.termSent.set(`${i}:x`, 1);
    go(200, '50', {}, d);
    expect(d.termSent.size).toBeLessThanOrEqual(201);
  });
});

describe('through the loader and the routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: (() => void) | null = null;
  const signals: Array<[number, string]> = [];
  const get = (url: string) => app.inject({ method: 'GET', url, headers: browserHeaders(t) });
  const post = (payload: unknown, headers: Record<string, string> = browserHeaders(t)) => app.inject({ method: 'POST', url: '/api/session-programs/stop', payload: payload as object, headers });
  let sid = '';
  beforeAll(async () => {
    t = makeCtx([]);
    restore = setEditionForTests('home');
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /session-programs/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
    setSignalForTests((pid, sig) => { signals.push([pid, sig]); });
    sid = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: sid, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: os.tmpdir() } });
    (t.ctx.sessions as unknown as { panePidOf: () => Promise<number | undefined> }).panePidOf = async () => process.pid; // this test process stands in for the terminal
  });
  afterAll(async () => { setSignalForTests(null); setViaApacheForTests(null); await stopFeatures(); restore?.(); await app.close(); await t.cleanup(); });
  afterEach(() => setCallingPane(null));

  it('is declared as the contract asks', () => {
    expect(feature).toMatchObject({ id: 'session-programs', group: 'sess', edition: 'both', defaultOn: { home: true, clean: true }, idea: 81 });
    expect(featureOn('session-programs')).toBe(true);
  });
  it('listing needs the login, a known session on this box with a terminal, and shows the tree with the terminal first and never stoppable', async () => {
    expect((await app.inject({ method: 'GET', url: `/api/session-programs?session=${sid}` })).statusCode).toBe(401);
    expect((await get('/api/session-programs')).statusCode).toBe(400);
    expect((await get('/api/session-programs?session=nobody')).statusCode).toBe(404);
    const child = spawn('sleep', ['4'], { stdio: 'ignore' });
    try {
      const r = (await get(`/api/session-programs?session=${sid}`)).json();
      expect(r.root).toBe(process.pid);
      expect(r.handsOff).toBe(false); // true or false (the card's always-on note reads true); not an always-on session here
      expect(r.programs[0]).toMatchObject({ pid: process.pid, kind: 'terminal', stoppable: false });
      const again = (await get(`/api/session-programs?session=${sid}`)).json();
      expect(again.at).toBe(r.at); // a second viewer within two seconds shares the reading
      const sleeper = r.programs.find((p: { pid: number }) => p.pid === child.pid);
      expect(sleeper).toMatchObject({ comm: 'sleep', ppid: process.pid, stoppable: true, kind: 'program' });
      expect(JSON.stringify(r)).not.toMatch(/\/home\/[a-z]+\/\.codeworks/);
      // Stop, with a stand-in for the signal: the press is logged and nothing real is signalled
      const stop = await post({ session: sid, pid: child.pid, start: sleeper.start });
      expect(stop.statusCode).toBe(200);
      expect(stop.json()).toEqual({ stopped: true, signal: 'SIGTERM' });
      expect(signals).toEqual([[child.pid, 'SIGTERM']]);
      const forced = await post({ session: sid, pid: child.pid, start: sleeper.start, comm: 'sleep', force: true });
      expect(forced.json()).toEqual({ stopped: true, signal: 'SIGKILL' });
      await new Promise((res) => setTimeout(res, 5));
      expect((await get(`/api/session-programs?session=${sid}`)).json().at).toBeGreaterThan(r.at); // a Stop drops the shared reading
      expect(JSON.stringify(r)).not.toContain('"args"');
    } finally { /* the sleeper ends by itself in 4 seconds */ }
  });
  it('Stop is the person\'s own: refused from a Claude session, without the stamp or login, and with wrong input', async () => {
    const own = { session: sid, pid: process.pid, start: '1' };
    setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'S' }));
    const r = await post(own);
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toMatch(/Only you can stop a program/);
    setCallingPane(null);
    expect((await post(own, {})).statusCode).toBe(401);
    const { cookie, 'x-csrf-token': csrf } = browserHeaders(t);
    expect((await post(own, { cookie, 'x-csrf-token': csrf })).statusCode).toBe(403);
    expect((await post({ session: sid, pid: 'x', start: '1' })).statusCode).toBe(400);
    expect((await post({ session: sid, pid: 1, start: '1' })).statusCode).toBe(400);
    expect((await post({ session: sid, pid: 12345, start: 'a b' })).statusCode).toBe(400);
    expect((await post({ session: 'nobody', pid: 2000, start: '1' })).statusCode).toBe(404);
    expect(signals.every(([pid]) => pid !== process.pid)).toBe(true);
  });
  it('the terminal process itself cannot be stopped from here', async () => {
    const start = (await get(`/api/session-programs?session=${sid}`)).json().programs[0].start;
    const r = await post({ session: sid, pid: process.pid, start });
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toMatch(/own terminal/);
  });
  it('a session whose terminal cannot be found is a plain 409', async () => {
    (t.ctx.sessions as unknown as { panePidOf: () => Promise<number | undefined> }).panePidOf = async () => undefined;
    expect((await get(`/api/session-programs?session=${sid}`)).statusCode).toBe(409);
    (t.ctx.sessions as unknown as { panePidOf: () => Promise<number | undefined> }).panePidOf = async () => process.pid;
  });
  it('off: both routes answer the marked 404', async () => {
    expect((await setFeature(app, t, 'session-programs', false)).statusCode).toBe(200);
    const r = await get(`/api/session-programs?session=${sid}`);
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('session-programs');
    expect((await post({ session: sid, pid: 2000, start: '1' })).statusCode).toBe(404);
    expect((await setFeature(app, t, 'session-programs', true)).statusCode).toBe(200);
  });
});
