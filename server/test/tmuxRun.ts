import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Every test run has a tmux socket of its own (server tests once started real Claude Code sessions on CodeWorks' live
 * socket, `-L codeworks`, and never ended them, until the box ran out of memory). vitest.config.ts (and web's vite.config.ts) call testTmuxSocket() once and hand the name to
 * every test file as CODEWORKS_TMUX_SOCKET (config.ts TMUX_SOCKET), so a Tmux made in a test, and the Terminal bridge,
 * use it. This global setup's teardown ends that tmux server when the run ends (its sessions one by one, then the server
 * process itself if it is still there): nothing a test started on it outlives the run. A run that was killed leaves its
 * server; the next run's setup ends it once its owner is gone. It never touches any other socket: only names made here
 * (cwtest-<pid>-<hex>), and never CodeWorks' own.
 *
 * The run's tmux reads no TMUX_TMPDIR (the configs blank it, and TMUX): a long TMUX_TMPDIR makes tmux fall back to its
 * default server (2026-10-09), and TMUX would send a bare `tmux` to the server the run was started from.
 */
const SOCKET = 'CODEWORKS_TMUX_SOCKET';
const OWNER = 'CODEWORKS_TEST_TMUX_OWNER';
const NAME = /^cwtest-(\d+)-[0-9a-f]{8}$/;
const LIVE = 'codeworks';

/** tmux as the run's tests run it: no TMUX_TMPDIR, no TMUX. */
function tmuxEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.TMUX_TMPDIR;
  delete env.TMUX;
  return env;
}

/** The folder tmux keeps -L sockets in without TMUX_TMPDIR. */
const socketDir = () => path.join('/tmp', `tmux-${process.getuid?.() ?? 0}`);

/** The run's throwaway socket name: made once per vitest process (the config is read more than once), reused after that. */
export function testTmuxSocket(): string {
  const had = process.env[SOCKET];
  if (had && NAME.test(had) && process.env[OWNER] === String(process.pid)) return had;
  const name = `cwtest-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  process.env[SOCKET] = name;
  process.env[OWNER] = String(process.pid);
  return name;
}

/**
 * A folder, in the run's temp folder, holding a `claude` that only says it is a stand-in and fails (exit 1). The configs
 * put it first on the run's PATH, so code a test reaches that runs `claude` by name (claude --version, auth status,
 * claude -p /usage, agents, a session a wrapper starts, a pane on the run's tmux server, which keeps the run's PATH) never
 * runs the real Claude Code. A test that wants a fake of its own puts it ahead of this one on PATH, as before.
 */
export function claudeStandInDir(runRoot: string): string {
  const dir = path.join(runRoot, 'claude-stand-in');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const bin = path.join(dir, 'claude');
  if (!fs.existsSync(bin)) {
    fs.writeFileSync(bin, "#!/bin/sh\necho 'CodeWorks test stand-in for claude: a test ran claude without stubbing it, so no Claude Code was run.' >&2\nexit 1\n", { mode: 0o755 });
  }
  return dir;
}

/** The run's PATH: the claude stand-in's folder first (claudeStandInDir), then the PATH the run was started with. */
export function testPath(runRoot: string): string {
  const dir = claudeStandInDir(runRoot);
  const rest = (process.env.PATH ?? '').split(path.delimiter).filter((d) => d && d !== dir);
  return [dir, ...rest].join(path.delimiter);
}

/** Whether a run's process is still going: its pid is alive and is a vitest. */
function runAlive(pid: number): boolean {
  try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('vitest'); } catch { return false; }
}

/** The process numbers of the tmux servers listening on this socket path (from /proc/net/unix and each process's fds). */
function serversOn(sockPath: string): number[] {
  let netUnix: string;
  try { netUnix = fs.readFileSync('/proc/net/unix', 'utf8'); } catch { return []; }
  const inodes = new Set<string>();
  for (const line of netUnix.split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length >= 8 && parseInt(f[3], 16) & 0x10000 && f.slice(7).join(' ') === sockPath) inodes.add(`socket:[${f[6]}]`);
  }
  if (!inodes.size) return [];
  const uid = process.getuid?.();
  const out: number[] = [];
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      if (uid !== undefined && fs.statSync(`/proc/${d}`).uid !== uid) continue;
      if (path.basename(fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0')[0] ?? '') !== 'tmux') continue;
      if (fs.readdirSync(`/proc/${d}/fd`).some((fd) => { try { return inodes.has(fs.readlinkSync(`/proc/${d}/fd/${fd}`)); } catch { return false; } })) out.push(Number(d));
    } catch { /* gone, or not ours */ }
  }
  return out;
}

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * End the tmux server on a throwaway test socket: each session by its id (kill-server is switched off on servers
 * CodeWorks sets up, tmuxServerLock.ts, and a server with no sessions left exits by itself), then, if the server is
 * still there, its process (SIGTERM, then SIGKILL). Refuses any name not made by testTmuxSocket.
 */
export function endTestTmux(name: string): void {
  if (name === LIVE || !NAME.test(name)) throw new Error(`endTestTmux: ${name} is not a test run's tmux socket`);
  const sockPath = path.join(socketDir(), name);
  if (!fs.existsSync(sockPath)) return;
  const env = tmuxEnv();
  let ids: string[] = [];
  try { ids = execFileSync('tmux', ['-L', name, 'list-sessions', '-F', '#{session_id}'], { env, encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter((s) => /^\$\d+$/.test(s)); } catch { /* no server, or it isn't answering: its process goes below */ }
  for (const id of ids) {
    try { execFileSync('tmux', ['-L', name, 'kill-session', '-t', id], { env, timeout: 10_000, stdio: 'ignore' }); } catch { /* already gone */ }
  }
  for (const sig of ['SIGTERM', 'SIGKILL'] as const) {
    let pids = serversOn(sockPath);
    for (let i = 0; i < 20 && pids.length; i++) { sleepSync(100); pids = serversOn(sockPath); }
    if (!pids.length) break;
    for (const pid of pids) { try { process.kill(pid, sig); } catch { /* gone */ } }
  }
  try { if (!serversOn(sockPath).length) fs.rmSync(sockPath, { force: true }); } catch { /* left for the next run */ }
}

/** Earlier runs' sockets whose run was killed (its vitest is gone): their servers are ended. */
function sweepDeadRuns(): void {
  let names: string[];
  try { names = fs.readdirSync(socketDir()); } catch { return; }
  for (const n of names) {
    const m = NAME.exec(n);
    if (!m || Number(m[1]) === process.pid || runAlive(Number(m[1]))) continue;
    // An hour old too: a run in a sandbox with its own process numbers would look dead from here (as test/tmpRun.ts).
    try { if (Date.now() - fs.lstatSync(path.join(socketDir(), n)).mtimeMs < 3_600_000) continue; } catch { continue; }
    try { endTestTmux(n); } catch { /* left for the next run */ }
  }
}

/** Global setup: earlier killed runs' servers go now; this run's server goes when the run ends, only by the process that
 *  named it (a vitest started inside a test inherits the variables and must not end the outer run's server). */
export default function setup(): () => void {
  sweepDeadRuns();
  const name = process.env[SOCKET];
  const mine = !!name && NAME.test(name) && process.env[OWNER] === String(process.pid);
  return () => { if (mine) endTestTmux(name); };
}
