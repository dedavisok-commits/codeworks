import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { exitedUnexpectedly, retryPolicy, Tmux, type RefusalHealer } from '../src/services/tmux.js';
import {
  controlClientSession, leftoverClients, listeningInodes, messageOf, nowTicks, parentGone, probeStateOf, readProc, socketServers, TmuxHealer, tmuxSocketPath,
  type ProbeState,
} from '../src/services/tmuxHeal.js';
import { buildApp } from '../src/app.js';
import { makeCtx } from './testctx.js';

// The unit tests of the tmux repair (services/tmuxHeal.ts) and of what Tmux does after a refused command. Nothing here
// runs tmux: the /proc they read is a fake one made in a temp folder, and the probes are scripted. The real tmux, on
// throwaway sockets, is in tmuxHealLive.test.ts.

const err = (stderr: string, code: unknown = 1) => Object.assign(new Error(`Command failed: tmux\n${stderr}`), { code, stderr });
const REFUSED = err('server exited unexpectedly\n');
const NO_SERVER = err('no server running on /tmp/tmux-1000/x\n');

describe('what a failed tmux command means', () => {
  it('"server exited unexpectedly" with exit code 1 is a refusal; nothing else is', () => {
    expect(exitedUnexpectedly(REFUSED)).toBe(true);
    expect(exitedUnexpectedly(NO_SERVER)).toBe(false);
    expect(exitedUnexpectedly(err('server exited unexpectedly', 2))).toBe(false);
    expect(exitedUnexpectedly(err('server exited unexpectedly', 'ENOENT'))).toBe(false);
    expect(exitedUnexpectedly(new Error('server exited unexpectedly'))).toBe(false);
    expect(exitedUnexpectedly(null)).toBe(false);
  });

  it('a probe tells a refusal, no server and anything else apart', () => {
    expect(probeStateOf(REFUSED)).toBe('refusing');
    expect(probeStateOf(NO_SERVER)).toBe('no-server');
    expect(probeStateOf(err('error connecting to /tmp/tmux-1000/x (No such file or directory)'))).toBe('no-server');
    expect(probeStateOf(err('error connecting to /tmp/tmux-1000/x (Permission denied)'))).toBe('error');
  });
});

describe('retryPolicy: what each command may do after the socket answers again', () => {
  it('reads and same-value settings run again', () => {
    for (const a of [['list-sessions', '-F', 'x'], ['has-session', '-t', '=a'], ['list-panes', '-s'], ['list-clients'], ['set-option', '-t', 'a', 'mouse', 'off'], ['resize-window', '-t', '=a:', '-x', '80'], ['load-buffer', '-b', 'b', '-'], ['display-message', '-p', '-t', '=a:', 'x'], ['capture-pane', '-p', '-t', '=a:']]) {
      expect(retryPolicy(a)).toBe('retry');
    }
  });
  it('display-message and capture-pane without -p, typing and pasting never run again', () => {
    for (const a of [['display-message', 'hi'], ['capture-pane', '-t', '=a:'], ['send-keys', '-t', '=a:', 'Enter'], ['paste-buffer', '-d', '-p', '-b', 'b'], ['kill-server'], ['rename-session', 'a']]) {
      expect(retryPolicy(a)).toBe('never');
    }
  });
  it('new-session and kill-session get their own checks; several commands in one never run again', () => {
    expect(retryPolicy(['new-session', '-d', '-s', 'cw-a-1'])).toBe('new-session');
    expect(retryPolicy(['kill-session', '-t', '=cw-a-1'])).toBe('kill');
    expect(retryPolicy(['new-session', '-d', '-s', 'x', ';', 'set-option', '-t', 'x', 'remain-on-exit', 'on'])).toBe('never');
  });
});

/** A Tmux whose every run is scripted: `answers` maps a command to what each of its runs does, in order. */
class Scripted extends Tmux {
  runs: string[][] = [];
  constructor(private answers: Record<string, Array<string | Error>>, healer: RefusalHealer | null) { super('tmux', 'cw-', 1000, { socket: 'cwheal-unit', healer }); }
  protected override async exec(args: string[]): Promise<string> {
    this.runs.push(args);
    const key = args[0] === 'has-session' ? `has-session ${args[2]}` : args[0];
    const next = this.answers[key]?.shift();
    if (next === undefined) throw new Error(`unscripted: ${args.join(' ')}`);
    if (next instanceof Error) throw next;
    return next;
  }
}
const healer = (answers: boolean) => { const asked: string[] = []; return { asked, afterRefusal: async (what: string) => { asked.push(what); return answers; } }; };

describe('Tmux after a refused command', () => {
  it('a read runs once more after the healer says tmux answers', async () => {
    const h = healer(true);
    const t = new Scripted({ 'list-sessions': [REFUSED, 'cw-a-1\t1\t0\t/x\tclaude\t0\t$1\n'] }, h);
    expect((await t.list()).map((s) => s.name)).toEqual(['cw-a-1']);
    expect(h.asked).toEqual(['tmux list-sessions']);
    expect(t.runs.length).toBe(2);
  });

  it('without a healer, or when tmux still refuses, the first failure stands and nothing runs again', async () => {
    const none = new Scripted({ 'list-sessions': [REFUSED] }, null);
    await expect(none.list()).rejects.toBe(REFUSED);
    expect(none.runs.length).toBe(1);
    const t = new Scripted({ 'list-sessions': [REFUSED] }, healer(false));
    await expect(t.list()).rejects.toBe(REFUSED);
    expect(t.runs.length).toBe(1);
  });

  it('only a refusal goes to the healer: another failure is thrown at once', async () => {
    const h = healer(true);
    const t = new Scripted({ 'kill-session': [err("can't find session: x")] }, h);
    await expect(t.kill('x')).rejects.toThrow(/can't find session/);
    expect(h.asked).toEqual([]);
  });

  it('typing is never sent twice', async () => {
    const t = new Scripted({ 'send-keys': [REFUSED] }, healer(true));
    await expect(t.sendKeys('cw-a-1', ['Enter'])).rejects.toBe(REFUSED);
    expect(t.runs.map((r) => r[0])).toEqual(['send-keys']);
  });

  it('new-session runs again only when the session is not there; when it is, the first run made it', async () => {
    const again = new Scripted({ 'new-session': [REFUSED, ''], 'has-session =cw-a-1': [NO_SERVER] }, healer(true));
    await again.tmux(['new-session', '-d', '-s', 'cw-a-1', '--', 'claude']);
    expect(again.runs.map((r) => r[0])).toEqual(['new-session', 'has-session', 'new-session']);
    const made = new Scripted({ 'new-session': [REFUSED], 'has-session =cw-a-1': [''] }, healer(true));
    await expect(made.tmux(['new-session', '-d', '-s', 'cw-a-1', '--', 'claude'])).resolves.toBe('');
    expect(made.runs.map((r) => r[0])).toEqual(['new-session', 'has-session']);
    const unknown = new Scripted({ 'new-session': [REFUSED], 'has-session =cw-a-1': [err('lost server')] }, healer(true));
    await expect(unknown.tmux(['new-session', '-d', '-s', 'cw-a-1', '--', 'claude'])).rejects.toBe(REFUSED);
  });

  it('kill-session is never run again: done when the session is gone, the failure stands while it is there', async () => {
    const gone = new Scripted({ 'kill-session': [REFUSED], 'has-session =cw-a-1': [err("can't find session: =cw-a-1")] }, healer(true));
    await gone.kill('cw-a-1');
    expect(gone.runs.map((r) => r[0])).toEqual(['kill-session', 'has-session']);
    const there = new Scripted({ 'kill-session': [REFUSED], 'has-session $3': [''] }, healer(true));
    await expect(there.killId('$3')).rejects.toBe(REFUSED);
    expect(there.runs.map((r) => r[0])).toEqual(['kill-session', 'has-session']);
  });
});

// ---- a fake /proc ----

let roots: string[] = [];
afterEach(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); roots = []; });

interface FakeProc { pid: number; ppid: number; uid: number; argv: string[]; state?: string; comm?: string; fds?: string[]; start?: string }
function fakeProc(procs: FakeProc[], netUnix = 'Num       RefCount Protocol Flags    Type St Inode Path\n'): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cwheal-proc-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'net'));
  fs.writeFileSync(path.join(root, 'net', 'unix'), netUnix);
  // 100 s after boot: 10000 clock ticks. A fake process starts at tick 1000 unless told otherwise.
  fs.writeFileSync(path.join(root, 'uptime'), '100.00 50.00\n');
  for (const p of procs) addProc(root, p);
  return root;
}
function addProc(root: string, p: FakeProc) {
  const d = path.join(root, String(p.pid));
  fs.mkdirSync(path.join(d, 'fd'), { recursive: true });
  // Fields after the name: state ppid pgrp session tty tpgid flags minflt cminflt majflt cmajflt utime stime cutime cstime
  // priority nice threads itreal starttime ...
  const after = [p.state ?? 'S', p.ppid, ...Array(17).fill(0), p.start ?? '1000', 0, 0].join(' ');
  fs.writeFileSync(path.join(d, 'stat'), `${p.pid} (${p.comm ?? 'tmux: client'}) ${after}`);
  fs.writeFileSync(path.join(d, 'status'), `Name:\ttmux\nUid:\t${p.uid}\t${p.uid}\t${p.uid}\t${p.uid}\n`);
  fs.writeFileSync(path.join(d, 'cmdline'), p.argv.join('\0') + '\0');
  (p.fds ?? []).forEach((l, i) => fs.symlinkSync(l, path.join(d, 'fd', String(i))));
}
const unixLine = (inode: number, p: string, listening = true) => `0000000000000000: 00000002 00000000 ${listening ? '00010000' : '00000000'} 0001 ${listening ? '01' : '03'} ${inode} ${p}\n`;
const ME = 1000;
const SELF = 4242;
const SOCK = 'cwheal-unit';
const client = (pid: number, ppid: number, extra: Partial<FakeProc> = {}): FakeProc => ({ pid, ppid, uid: ME, argv: ['tmux', '-L', SOCK, '-C', 'attach-session', '-t', `=cw-a-${pid}`], ...extra });

describe('reading /proc', () => {
  it('the socket path is $TMUX_TMPDIR or /tmp, then tmux-<uid>', () => {
    expect(tmuxSocketPath('s', {}, 12345678)).toBe('/tmp/tmux-12345678/s');
    expect(tmuxSocketPath('s', { TMUX_TMPDIR: '' }, 12345678)).toBe('/tmp/tmux-12345678/s');
    expect(tmuxSocketPath('s', { TMUX_TMPDIR: '/run/x' }, 12345678)).toBe('/run/x/tmux-12345678/s');
  });

  it('finds only listening sockets bound to exactly that path', () => {
    const text = 'Num RefCount Protocol Flags Type St Inode Path\n' + unixLine(11, '/tmp/tmux-1000/a') + unixLine(12, '/tmp/tmux-1000/a', false) + unixLine(13, '/tmp/tmux-1000/ab') + unixLine(14, '/tmp/tmux-1000/a b') + '0000: 00000003 00000000 00000000 0001 03 15\n';
    expect(listeningInodes(text, '/tmp/tmux-1000/a')).toEqual(['11']);
    expect(listeningInodes(text, '/tmp/tmux-1000/a b')).toEqual(['14']);
  });

  it('reads a process whose name holds spaces and parentheses', () => {
    const root = fakeProc([{ pid: 7, ppid: 3, uid: ME, argv: ['tmux', '-L', 'x'], comm: 'odd ) name (x)', start: '98765' }]);
    expect(readProc(root, 7)).toEqual({ pid: 7, ppid: 3, uid: ME, state: 'S', startTime: '98765', argv: ['tmux', '-L', 'x'] });
    expect(readProc(root, 8)).toBeNull();
  });

  it('tells a control client of our socket from everything else', () => {
    expect(controlClientSession(['tmux', '-L', SOCK, '-C', 'attach-session', '-t', '=cw-a-1'], SOCK)).toBe('cw-a-1');
    expect(controlClientSession(['/usr/bin/tmux', `-L${SOCK}`, '-CC', 'attach', '-t=cw-b-2'], SOCK)).toBe('cw-b-2');
    expect(controlClientSession(['tmux', '-uC', '-L', SOCK, 'attach-session'], SOCK)).toBe('');
    // Another socket, no -C, a -S path, another command, another program: never.
    expect(controlClientSession(['tmux', '-L', 'codeworks-test', '-C', 'attach-session', '-t', '=a'], SOCK)).toBeNull();
    expect(controlClientSession(['tmux', '-L', SOCK, 'attach-session', '-t', '=a'], SOCK)).toBeNull();
    expect(controlClientSession(['tmux', '-S', '/tmp/x', '-L', SOCK, '-C', 'attach-session'], SOCK)).toBeNull();
    expect(controlClientSession(['tmux', '-L', SOCK, '-C', 'new-session'], SOCK)).toBeNull();
    expect(controlClientSession(['tmux', '-f', '-C', '-L', SOCK, 'attach-session'], SOCK)).toBeNull(); // -C here is -f's file
    expect(controlClientSession(['bash', '-c', `tmux -L ${SOCK} -C attach-session`], SOCK)).toBeNull();
    expect(controlClientSession(['tmuxx', '-L', SOCK, '-C', 'attach-session'], SOCK)).toBeNull();
    expect(controlClientSession([], SOCK)).toBeNull();
  });

  it('a leftover is our user\'s control client of our socket whose parent is gone', () => {
    const root = fakeProc([
      client(100, 1), // an earlier CodeWorks' client, its parent gone: handed to process 1, a leftover
      client(101, 777), // its parent (777) no longer exists: a leftover
      client(102, SELF), // this CodeWorks' open Terminal window: kept
      client(103, 1, { uid: 1001 }), // another user's: never looked at
      client(104, 1, { argv: ['tmux', '-L', 'other-socket', '-C', 'attach-session', '-t', '=x'] }), // another socket
      client(105, 1, { state: 'Z' }), // already ended
      client(106, 800), // a second CodeWorks on the same socket (a dev server), still running: kept
      client(107, 801), // taken in by the user's systemd: a leftover
      client(108, 802), // its parent is a zombie (it has ended): a leftover
      client(109, 803), // a program the user attached with -C itself (its shell still runs): kept
      { pid: SELF, ppid: 1, uid: ME, argv: ['node', 'server/dist/index.js'] },
      { pid: 800, ppid: 1, uid: ME, argv: ['node', 'node_modules/.bin/tsx', 'src/index.ts'] },
      { pid: 801, ppid: 1, uid: ME, argv: ['/usr/lib/systemd/systemd', '--user'] },
      { pid: 802, ppid: 1, uid: ME, argv: ['node'], state: 'Z' },
      { pid: 803, ppid: 1, uid: ME, argv: ['-bash'] },
    ]);
    expect(leftoverClients(root, SOCK, ME, SELF).map((l) => [l.pid, l.session])).toEqual([[100, 'cw-a-100'], [101, 'cw-a-101'], [107, 'cw-a-107'], [108, 'cw-a-108']]);
    expect([1, 0, 777, 801, 802].map((p) => parentGone(root, p))).toEqual([true, true, true, true, true]);
    expect([800, 803, SELF].map((p) => parentGone(root, p))).toEqual([false, false, false]);
  });

  it('reads now in clock ticks after boot, or null without /proc/uptime', () => {
    const root = fakeProc([]);
    expect(nowTicks(root)).toBe(10000);
    fs.rmSync(path.join(root, 'uptime'));
    expect(nowTicks(root)).toBeNull();
    expect(nowTicks('/proc')).toBeGreaterThan(0);
  });

  it('the server is the tmux process of our user that holds the listening socket; its terminals are counted', () => {
    const p = `/tmp/tmux-${ME}/${SOCK}`;
    const root = fakeProc([
      { pid: 50, ppid: 1, uid: ME, argv: ['tmux', '-L', SOCK, 'new-session'], fds: ['/dev/null', 'socket:[900]', '/dev/ptmx', '/dev/ptmx'] },
      { pid: 51, ppid: 50, uid: ME, argv: ['claude'] },
      { pid: 52, ppid: 1, uid: ME, argv: ['tmux', '-L', 'other', 'new-session'], fds: ['socket:[901]'] },
      { pid: 53, ppid: 1, uid: ME, argv: ['python3', 'x'], fds: ['socket:[900]'] }, // not tmux: never taken for the server
      { pid: 54, ppid: 1, uid: 1001, argv: ['tmux'], fds: ['socket:[900]'] }, // another user
      client(55, 1, { fds: ['socket:[902]'] }), // a client's connection is not the listening socket
    ], 'Num\n' + unixLine(900, p) + unixLine(901, `/tmp/tmux-${ME}/other`) + unixLine(902, p, false));
    expect(socketServers(root, p, ME)).toEqual([{ pid: 50, startTime: '1000', terminals: 2, children: 1 }]);
    expect(socketServers(root, `/tmp/tmux-${ME}/nothing`, ME)).toEqual([]);
  });
});

/** A healer on a fake /proc whose probes are scripted, and whose signals end the fake process (or don't). */
class FakeHealer extends TmuxHealer {
  probes: ProbeState[] = [];
  answers: ProbeState[];
  logs: string[] = [];
  signals: Array<[number, string]> = [];
  constructor(root: string, answers: ProbeState[], stubborn: number[] = []) {
    const logs: string[] = [];
    const signals: Array<[number, string]> = [];
    super({
      socket: SOCK, procRoot: root, uid: ME, selfPid: SELF, env: { TMUX_TMPDIR: '/nonexistent-tmpdir' }, log: (m) => logs.push(m),
      settleMs: 1, probeGapMs: 1, graceMs: 30, answerWaitMs: 20,
      kill: (pid, sig) => { signals.push([pid, sig]); if (!stubborn.includes(pid) || sig === 'SIGKILL') fs.rmSync(path.join(root, String(pid)), { recursive: true, force: true }); },
    });
    this.answers = answers;
    this.logs = logs;
    this.signals = signals;
  }
  override async probe(): Promise<ProbeState> { const s = this.answers.length > 1 ? this.answers.shift()! : this.answers[0]; this.probes.push(s); return s; }
}
const SOCK_PATH = `/nonexistent-tmpdir/tmux-${ME}/${SOCK}`;

describe('TmuxHealer.repair', () => {
  it('a refusal that clears by itself changes nothing (a command only waits and looks)', async () => {
    const root = fakeProc([client(100, 1)]);
    const h = new FakeHealer(root, ['refusing', 'no-server']);
    expect(await h.afterRefusal('tmux list-sessions')).toBe(true);
    expect(h.signals).toEqual([]);
    expect(fs.existsSync(path.join(root, '100'))).toBe(true);
  });

  it('stuck: the leftover client is ended, and when the server then finishes on its own nothing else is touched', async () => {
    const root = fakeProc([client(100, 1), client(102, SELF)], 'Num\n' + unixLine(900, SOCK_PATH));
    addProc(root, { pid: 50, ppid: 1, uid: ME, argv: ['tmux'], fds: ['socket:[900]'] });
    const h = new FakeHealer(root, ['refusing', 'refusing', 'refusing', 'refusing', 'no-server']);
    const r = await h.repair('button');
    expect(r).toMatchObject({ stuck: true, fixed: true, serverEnded: null, after: 'no-server', endedClients: [{ pid: 100, session: 'cw-a-100', how: 'SIGTERM' }] });
    expect(h.signals).toEqual([[100, 'SIGTERM']]);
    expect(fs.existsSync(path.join(root, '102'))).toBe(true); // this CodeWorks' own client
    expect(r.message).toBe('Ended 1 leftover terminal connection from an earlier CodeWorks run. tmux had no sessions left and was stuck shutting down; with the leftover connection gone it finished on its own. The next session starts a fresh tmux.');
    expect(h.logs.join('\n')).toMatch(/process 100 \(session cw-a-100\), whose parent is gone \(it now hangs off process 1\)/);
  });

  it('still stuck after that: the server process (found by its socket, holding no terminal) is ended, SIGTERM then SIGKILL', async () => {
    const root = fakeProc([], 'Num\n' + unixLine(900, SOCK_PATH));
    addProc(root, { pid: 50, ppid: 1, uid: ME, argv: ['tmux', '-L', SOCK], fds: ['socket:[900]'] });
    addProc(root, { pid: 51, ppid: 50, uid: ME, argv: ['sleep', '300'] });
    let ended = false;
    const h = new FakeHealer(root, ['refusing'], [50]);
    h.probe = async () => { const s: ProbeState = ended || !fs.existsSync(path.join(root, '50')) ? (ended = true, 'no-server') : 'refusing'; h.probes.push(s); return s; };
    const r = await h.repair('command');
    expect(h.signals).toEqual([[50, 'SIGTERM'], [50, 'SIGKILL']]);
    expect(r).toMatchObject({ stuck: true, fixed: true, serverEnded: { pid: 50, how: 'SIGKILL', leftPrograms: 1 }, after: 'no-server' });
    expect(r.message).toMatch(/stuck shutting down, so it was ended \(process 50\)\. The next session starts a fresh tmux\.$/);
    expect(fs.existsSync(path.join(root, '51'))).toBe(true); // its program is left alone
  });

  it('a server that started after the refusals began is a new one, and is never ended', async () => {
    const root = fakeProc([], 'Num\n' + unixLine(900, SOCK_PATH));
    // Started at tick 20000, after "now" (10000): the stuck server finished exiting and a New session started this one.
    addProc(root, { pid: 50, ppid: 1, uid: ME, argv: ['tmux'], fds: ['socket:[900]'], start: '20000' });
    const h = new FakeHealer(root, ['refusing']);
    const r = await h.repair('button');
    expect(h.signals).toEqual([]);
    expect(r.notEnded).toMatch(/started after the refusals began, so it is a new one/);
    const noClock = fakeProc([], 'Num\n' + unixLine(900, SOCK_PATH));
    addProc(noClock, { pid: 50, ppid: 1, uid: ME, argv: ['tmux'], fds: ['socket:[900]'] });
    fs.rmSync(path.join(noClock, 'uptime'));
    const h2 = new FakeHealer(noClock, ['refusing']);
    expect((await h2.repair('button')).notEnded).toMatch(/couldn't read the clock/);
    expect(h2.signals).toEqual([]);
  });

  it('a server that answers when looked at once more, right before the signal, is not ended', async () => {
    const root = fakeProc([], 'Num\n' + unixLine(900, SOCK_PATH));
    addProc(root, { pid: 50, ppid: 1, uid: ME, argv: ['tmux'], fds: ['socket:[900]'] });
    // Every probe of the repair refuses (4, then the wait for an answer, about 20 ms at most), and the one just before the
    // signal answers.
    let n = 0;
    const h = new FakeHealer(root, ['refusing']);
    h.probe = async () => { n++; const s: ProbeState = fs.existsSync(path.join(root, 'answering')) ? 'ok' : 'refusing'; h.probes.push(s); return s; };
    const orig = h['untilAnswering'].bind(h);
    h['untilAnswering'] = async (ms: number) => { const s = await orig(ms); fs.writeFileSync(path.join(root, 'answering'), ''); return s; };
    const r = await h.repair('button');
    expect(n).toBeGreaterThan(4);
    expect(h.signals).toEqual([]);
    expect(r).toMatchObject({ stuck: true, serverEnded: null, after: 'ok', fixed: true });
  });

  it('a server that still holds a terminal (a live pane) is never ended', async () => {
    const root = fakeProc([], 'Num\n' + unixLine(900, SOCK_PATH));
    addProc(root, { pid: 50, ppid: 1, uid: ME, argv: ['tmux'], fds: ['socket:[900]', '/dev/ptmx'] });
    const h = new FakeHealer(root, ['refusing']);
    const r = await h.repair('button');
    expect(h.signals).toEqual([]);
    expect(r).toMatchObject({ stuck: true, fixed: false, serverEnded: null });
    expect(r.notEnded).toMatch(/still holds 1 terminal open/);
    expect(r.message).toMatch(/still refuses every connection: the tmux server \(process 50\) still holds 1 terminal open/);
  });

  it('nothing is ended when no process, or more than one, holds the socket', async () => {
    const none = new FakeHealer(fakeProc([]), ['refusing']);
    expect((await none.repair('button')).notEnded).toMatch(/no process of this user listens/);
    const root = fakeProc([], 'Num\n' + unixLine(900, SOCK_PATH));
    addProc(root, { pid: 50, ppid: 1, uid: ME, argv: ['tmux'], fds: ['socket:[900]'] });
    addProc(root, { pid: 60, ppid: 1, uid: ME, argv: ['tmux'], fds: ['socket:[900]'] });
    const two = new FakeHealer(root, ['refusing']);
    expect((await two.repair('button')).notEnded).toMatch(/more than one process/);
    expect(two.signals).toEqual([]);
  });

  it('a healthy tmux: the button still ends leftovers (prevention) and says so; a command never does', async () => {
    const root = fakeProc([client(100, 1), client(102, SELF)]);
    const cmd = new FakeHealer(root, ['ok']);
    expect(await cmd.afterRefusal('tmux has-session')).toBe(true);
    expect(cmd.signals).toEqual([]);
    const btn = new FakeHealer(root, ['ok']);
    const r = await btn.repair('button');
    expect(r).toMatchObject({ stuck: false, fixed: true, endedClients: [{ pid: 100 }] });
    expect(r.message).toBe('Ended 1 leftover terminal connection from an earlier CodeWorks run. tmux was answering normally.');
    expect(fs.existsSync(path.join(root, '102'))).toBe(true);
  });

  it('one repair at a time: a second ask gets the first one\'s report', async () => {
    const h = new FakeHealer(fakeProc([]), ['ok']);
    const [a, b] = await Promise.all([h.repair('button'), h.repair('command')]);
    expect(a).toBe(b);
  });

  it('the tick ends leftovers, and a refused probe starts the repair', async () => {
    const root = fakeProc([client(100, 1)]);
    const h = new FakeHealer(root, ['ok']);
    await h.tick();
    expect(h.signals).toEqual([[100, 'SIGTERM']]);
    const stuck = new FakeHealer(fakeProc([]), ['refusing']);
    await stuck.tick();
    expect(stuck.last?.stuck).toBe(true);
  });

  it('a process number given to a new process is left alone (its start time differs)', async () => {
    const root = fakeProc([client(100, 1, { start: '1' })]);
    const h = new FakeHealer(root, ['ok']);
    const found = h.leftovers()[0]!;
    fs.writeFileSync(path.join(root, '100', 'stat'), fs.readFileSync(path.join(root, '100', 'stat'), 'utf8').replace(/ 1 0 0$/, ' 2 0 0'));
    expect(found.startTime).toBe('1');
    // Between being found and being ended, process 100 became another process: it is not signalled.
    expect(await h['end'](found.pid, found.startTime)).toBe('gone');
    expect(h.signals).toEqual([]);
  });

  it("refuses CodeWorks' own socket under the test runner", () => {
    expect(() => new TmuxHealer({ socket: 'codeworks' })).toThrow(/may not repair/);
  });

  it('says what it did in plain words', () => {
    const base = { stuck: false, endedClients: [], serverEnded: null, after: 'ok' as const, fixed: true };
    expect(messageOf({ ...base, before: 'ok' })).toBe('tmux is answering normally; nothing needed fixing.');
    expect(messageOf({ ...base, before: 'no-server', after: 'no-server' })).toBe('No tmux was running; the next session starts a fresh one.');
    expect(messageOf({ ...base, before: 'refusing', stuck: true, endedClients: [{ pid: 1, session: 'a', how: 'SIGTERM' }, { pid: 2, session: 'b', how: 'SIGKILL' }], serverEnded: { pid: 9, how: 'SIGTERM', leftPrograms: 0 }, after: 'no-server' }))
      .toBe('Ended 2 leftover terminal connections from an earlier CodeWorks run. tmux had no sessions left and was stuck shutting down, so it was ended (process 9). The next session starts a fresh tmux.');
  });
});

describe('the routes', () => {
  it('POST /api/tmux/repair runs the repair behind the login, and answers what it did', async () => {
    const t = makeCtx();
    const asked: string[] = [];
    t.ctx.tmuxHealer = { repair: async (trigger: string) => { asked.push(trigger); return { trigger, before: 'refusing', stuck: true, endedClients: [{ pid: 1, session: 'a', how: 'SIGTERM' }], serverEnded: null, after: 'no-server', fixed: true, message: 'done' }; } } as unknown as TmuxHealer;
    const app = await buildApp(t.ctx);
    expect((await app.inject({ method: 'POST', url: '/api/tmux/repair', payload: {} })).statusCode).toBe(401);
    const r = await app.inject({ method: 'POST', url: '/api/tmux/repair', headers: { cookie: t.cookie, 'x-csrf-token': t.csrf }, payload: {} });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ fixed: true, stuck: true, message: 'done', endedClients: 1, serverEnded: false, before: 'refusing', after: 'no-server' });
    expect(asked).toEqual(['button']);
    await app.close();
    await t.cleanup();
  });

  it('a start tmux refused answers the tmux-stuck code, for the Fix tmux button', async () => {
    const t = makeCtx();
    t.ctx.sessions.start = async () => { throw REFUSED; };
    const app = await buildApp(t.ctx);
    const r = await app.inject({ method: 'POST', url: '/api/sessions', headers: { cookie: t.cookie, 'x-csrf-token': t.csrf }, payload: { project: os.tmpdir() } });
    expect(r.statusCode).toBe(503);
    expect(r.json()).toMatchObject({ code: 'tmux-stuck' });
    expect(r.json().error).toMatch(/server exited unexpectedly.*Fix tmux/);
    await app.close();
    await t.cleanup();
  });
});
