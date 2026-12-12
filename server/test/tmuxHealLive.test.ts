import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { Tmux } from '../src/services/tmux.js';
import { readProc, socketServers, TmuxHealer, tmuxSocketPath, type ProbeState } from '../src/services/tmuxHeal.js';

// The tmux repair against a real tmux (3.6 on this box), on throwaway sockets only: cwheal-test-<pid>-<n>, in tmux's
// default folder (no TMUX_TMPDIR: a long one makes tmux fall back to its default server). CodeWorks' own socket is never
// used (TmuxHealer refuses it under the test runner), nothing here runs kill-server, and every throwaway server is ended
// by its own process number, found by its socket.
//
// How the stuck state is made for real: a session that prints all the time, a control client (-C) of it left running by a
// shell that has already exited (so its parent is not this process, as with a client an earlier CodeWorks left) whose
// output nobody reads, then SIGTERM to the throwaway server (how tmux's own shutdown starts). tmux then destroys its
// sessions and waits for its clients to go; that one never goes, and every new connection is closed at once ("server
// exited unexpectedly"). Killing the sessions with such a client attached was tried too: on tmux 3.6 the server then
// stays up and answers, so that alone is not the stuck state.

const hasTmux = (() => { try { execFileSync('tmux', ['-V'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const run = promisify(execFile);
const env: NodeJS.ProcessEnv = { ...process.env };
delete env.TMUX;
delete env.TMUX_TMPDIR;
const uid = process.getuid?.() ?? -1;
let n = 0;
const sockets: string[] = [];
const spawned: ChildProcess[] = [];
const orphans: number[] = [];
const newSocket = () => { const s = `cwheal-test-${process.pid}-${++n}`; sockets.push(s); return s; };
const t = (sock: string, args: string[]) => run('tmux', ['-f', '/dev/null', '-L', sock, ...args], { env, timeout: 10_000 });
const probe = (sock: string): Promise<ProbeState> => new TmuxHealer({ socket: sock, env, log: () => undefined }).probe();
const serverOf = (sock: string) => socketServers('/proc', tmuxSocketPath(sock, env, uid), uid);
const alive = (pid: number) => { const p = readProc('/proc', pid); return !!p && p.state !== 'Z'; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PRINTER = 'while :; do seq 1 20000; done';
const fifoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwheal-fifo-'));

/**
 * A control client of `sock` started by a short-lived Node process that exits at once, so its parent is not this process
 * (as with a client an earlier CodeWorks left). Its input and output are FIFOs it holds open for reading and writing
 * (Node closes a child's pipes when that child exits): its input never ends (a control client whose input ends detaches),
 * and nobody ever reads its output, which backs up there.
 */
async function orphanClient(sock: string, session: string): Promise<number> {
  const fifo = (name: string) => { const f = path.join(fifoDir, `${name}-${++n}`); execFileSync('mkfifo', [f]); return fs.openSync(f, 'r+'); };
  const input = fifo('in');
  const output = fifo('out');
  const code = `const c = require('child_process').spawn('tmux', ['-L', ${JSON.stringify(sock)}, '-C', 'attach-session', '-t', ${JSON.stringify(`=${session}`)}], { stdio: ['inherit', 'inherit', 'ignore'], detached: true }); process.stderr.write(c.pid + '\\n'); c.unref();`;
  const mid = spawn(process.execPath, ['-e', code], { env, stdio: [input, output, 'pipe'] });
  fs.closeSync(input);
  fs.closeSync(output);
  spawned.push(mid);
  const pid = await new Promise<number>((resolve, reject) => {
    let err = '';
    mid.stderr!.on('data', (d: Buffer) => { err += String(d); const m = /^(\d+)\n/.exec(err); if (m) resolve(Number(m[1])); });
    mid.once('error', reject);
    mid.once('exit', () => setTimeout(() => reject(new Error(`no client started: ${err}`)), 100));
  });
  orphans.push(pid);
  return pid;
}

/** A control client of `sock` whose parent is this process, reading its output (like an open Terminal window). */
function ownClient(sock: string, session: string): ChildProcess {
  const c = spawn('tmux', ['-L', sock, '-C', 'attach-session', '-t', `=${session}`], { env, stdio: 'pipe' });
  c.stdout!.on('data', () => undefined);
  spawned.push(c);
  return c;
}

/**
 * A control client of `sock` held by another running program (a child of this process that reads its output and stays
 * up): like a second CodeWorks on the same socket, or a program someone attached with -C. Its parent is alive, so it is
 * never a leftover. Answers the client's process number.
 */
async function heldClient(sock: string, session: string): Promise<number> {
  const code = `const c = require('child_process').spawn('tmux', ['-L', ${JSON.stringify(sock)}, '-C', 'attach-session', '-t', ${JSON.stringify(`=${session}`)}], { stdio: 'pipe' }); c.stdout.on('data', () => {}); process.stdout.write(c.pid + '\\n'); setInterval(() => {}, 1000);`;
  const holder = spawn(process.execPath, ['-e', code], { env, stdio: ['ignore', 'pipe', 'ignore'] });
  spawned.push(holder);
  const pid = await new Promise<number>((resolve, reject) => {
    let out = '';
    holder.stdout!.on('data', (d: Buffer) => { out += String(d); const m = /^(\d+)\n/.exec(out); if (m) resolve(Number(m[1])); });
    holder.once('error', reject);
    holder.once('exit', () => reject(new Error(`no client started: ${out}`)));
  });
  orphans.push(pid);
  expect(readProc('/proc', pid)!.ppid).toBe(holder.pid);
  return pid;
}

const liveServer = () => { try { return serverOf('codeworks').map((s) => s.pid); } catch { return []; } };
const liveBefore = hasTmux ? liveServer() : [];

afterAll(async () => {
  for (const pid of orphans) if (alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  for (const c of spawned) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
  await sleep(200);
  for (const s of sockets) {
    for (const srv of serverOf(s)) { try { process.kill(srv.pid, 'SIGKILL'); } catch { /* gone */ } }
    fs.rmSync(tmuxSocketPath(s, env, uid), { force: true });
  }
  fs.rmSync(fifoDir, { recursive: true, force: true });
  // CodeWorks' own tmux server is the same process it was before these tests (none of it was touched).
  if (hasTmux) expect(liveServer()).toEqual(liveBefore);
});

describe.skipIf(!hasTmux)('the tmux repair, on a real tmux with throwaway sockets', () => {
  it('reproduces the stuck state, and repair() ends the leftover client and the stuck server; another socket is untouched', async () => {
    const A = newSocket();
    const B = newSocket();
    await t(A, ['new-session', '-d', '-s', 'p1', '-x', '80', '-y', '24', PRINTER]);
    await t(A, ['new-session', '-d', '-s', 'p2', 'sleep 300']);
    await t(B, ['new-session', '-d', '-s', 'b1', 'sleep 300']);
    const leftover = await orphanClient(A, 'p1');
    const otherSocketsClient = await orphanClient(B, 'b1');
    await sleep(1500); // the printer fills the unread pipe
    expect(readProc('/proc', leftover)!.ppid).not.toBe(process.pid);
    const [server] = serverOf(A);
    expect(server).toBeDefined();
    const serverB = serverOf(B)[0]!.pid;

    process.kill(server!.pid, 'SIGTERM');
    await sleep(500);
    // Stuck: every probe refused, the server and the client still there.
    const seen: ProbeState[] = [];
    for (let i = 0; i < 4; i++) { seen.push(await probe(A)); await sleep(300); }
    expect(seen).toEqual(['refusing', 'refusing', 'refusing', 'refusing']);
    expect(alive(server!.pid)).toBe(true);
    expect(alive(leftover)).toBe(true);
    expect(serverOf(A)[0]!.terminals).toBe(0); // told to exit, it destroyed its sessions: no live pane is left

    const logs: string[] = [];
    const healer = new TmuxHealer({ socket: A, env, log: (m) => logs.push(m) });
    const r = await healer.repair('button');
    expect(r.stuck).toBe(true);
    expect(r.endedClients.map((c) => c.pid)).toEqual([leftover]);
    expect(r.fixed).toBe(true);
    expect(r.after).toBe('no-server');
    expect(alive(leftover)).toBe(false);
    expect(alive(server!.pid)).toBe(false);
    expect(logs.join('\n')).toMatch(new RegExp(`process ${leftover} \\(session p1\\)`));
    // With the leftover gone, tmux 3.6 finishes its exit on its own: the server never had to be ended.
    expect(r.serverEnded).toBeNull();

    // The other socket: its server, session and leftover client are as they were.
    expect(alive(otherSocketsClient)).toBe(true);
    expect(serverOf(B)[0]?.pid).toBe(serverB);
    expect((await t(B, ['list-sessions', '-F', '#{session_name}'])).stdout.trim()).toBe('b1');

    // A new session starts a fresh server.
    await t(A, ['new-session', '-d', '-s', 'fresh', 'sleep 30']);
    expect((await t(A, ['list-sessions', '-F', '#{session_name}'])).stdout.trim()).toBe('fresh');
    await t(A, ['kill-session', '-t', '=fresh']);
    await t(B, ['kill-session', '-t', '=b1']);
  }, 60_000);

  it('a server that ignores its leftover being ended is ended itself (SIGTERM, then SIGKILL), found by its socket', async () => {
    const A = newSocket();
    await t(A, ['new-session', '-d', '-s', 'p1', '-x', '80', '-y', '24', PRINTER]);
    const leftover = await orphanClient(A, 'p1');
    await sleep(1500);
    const server = serverOf(A)[0]!;
    process.kill(server.pid, 'SIGTERM');
    await sleep(500);
    expect(await probe(A)).toBe('refusing');
    // The healer is told the leftover's parent is "this CodeWorks", so the leftover counts as its own and is kept: the
    // server stays stuck after the first step, and only ending the server itself can repair it.
    const parent = readProc('/proc', leftover)!.ppid;
    const logs: string[] = [];
    const healer = new TmuxHealer({ socket: A, env, selfPid: parent, log: (m) => logs.push(m) });
    expect(healer.leftovers()).toEqual([]);
    const r = await healer.repair('command');
    expect(r.stuck).toBe(true);
    expect(r.endedClients).toEqual([]);
    expect(r.serverEnded?.pid).toBe(server.pid);
    expect(['SIGTERM', 'SIGKILL']).toContain(r.serverEnded?.how);
    expect(r.fixed).toBe(true);
    expect(alive(server.pid)).toBe(false);
    expect(logs.join('\n')).toMatch(/ending the stuck tmux server .*found by its listening socket/);
  }, 60_000);

  it('Tmux itself, after a refused list, waits, repairs and runs it again; a new session then starts a fresh tmux', async () => {
    const A = newSocket();
    await t(A, ['new-session', '-d', '-s', 'p1', '-x', '80', '-y', '24', PRINTER]);
    await orphanClient(A, 'p1');
    await sleep(1500);
    process.kill(serverOf(A)[0]!.pid, 'SIGTERM');
    await sleep(500);
    expect(await probe(A)).toBe('refusing');
    const healer = new TmuxHealer({ socket: A, env, log: () => undefined });
    const tmux = new Tmux('tmux', 'cw-', 20_000, { socket: A, healer });
    expect(await tmux.list()).toEqual([]);
    const dir = fs.mkdtempSync(`${os.tmpdir()}/cwheal-`);
    try {
      await tmux.create('cw-heal-1', dir, ['sleep', '30']);
      expect((await tmux.list()).map((s) => s.name)).toEqual(['cw-heal-1']);
      await tmux.kill('cw-heal-1');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);

  it('repair() does nothing to a healthy server with sessions, clients whose parent is this process, and one held by another running program', async () => {
    const H = newSocket();
    await t(H, ['new-session', '-d', '-s', 'h1', 'sleep 300']);
    await t(H, ['new-session', '-d', '-s', 'h2', PRINTER]);
    const c1 = ownClient(H, 'h1');
    const c2 = ownClient(H, 'h2');
    const held = await heldClient(H, 'h1');
    await sleep(800);
    const before = serverOf(H)[0]!;
    expect(before.terminals).toBe(2);
    const logs: string[] = [];
    const healer = new TmuxHealer({ socket: H, env, log: (m) => logs.push(m) });
    expect(healer.leftovers()).toEqual([]);
    const r = await healer.repair('button');
    expect(r).toMatchObject({ before: 'ok', stuck: false, endedClients: [], serverEnded: null, fixed: true });
    expect(r.message).toBe('tmux is answering normally; nothing needed fixing.');
    await healer.tick();
    expect(logs).toEqual([]);
    expect(alive(c1.pid!)).toBe(true);
    expect(alive(c2.pid!)).toBe(true);
    expect(alive(held)).toBe(true);
    expect(serverOf(H)[0]?.pid).toBe(before.pid);
    expect((await t(H, ['list-sessions', '-F', '#{session_name}'])).stdout.trim().split('\n').sort()).toEqual(['h1', 'h2']);
    await t(H, ['kill-session', '-t', '=h1']);
    await t(H, ['kill-session', '-t', '=h2']);
  }, 60_000);
});
