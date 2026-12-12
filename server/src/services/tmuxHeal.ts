import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { exitedUnexpectedly, localNoServer, type RefusalHealer } from './tmux.js';

/**
 * Repairing a tmux that is stuck shutting down (seen 2026-11-09). What happened: CodeWorks' tmux server had no sessions left
 * and had started to exit, but tmux exits only once its last client is gone, and one client never went: a terminal
 * connection (`tmux -C attach-session`, termBridge.ts ControlClient) left running by an earlier CodeWorks, whose output
 * nobody read any more. While it waits, the server closes every new connection at once, so every tmux command, New session
 * included, failed with "server exited unexpectedly". Ending that leftover client let the server finish, and the next
 * command started a fresh one.
 *
 * Tried on tmux 3.6 with throwaway sockets: a -C client whose output isn't read (or a stopped one) holds a server that was
 * told to exit (SIGTERM, which is how tmux's own shutdown starts) in that state for good; killing every session with such a
 * client attached did NOT do it (the server stayed up and answered).
 *
 * Why a server that keeps refusing has no sessions: tmux closes new connections only once its exit flag is set, and it sets
 * that flag only when told to stop (SIGTERM) or by kill-server, both of which destroy every session first. That rule of
 * tmux's is the guarantee. That the server holds no terminal (/dev/ptmx) is only an extra hint that no pane is alive: a
 * session whose program has ended (CodeWorks keeps such panes, remain-on-exit) holds no terminal either.
 *
 * Three ways in, all here:
 * 1. A command refused that way (Tmux.tmux): afterRefusal waits about a second (a server only finishing its exit answers
 *    the same for a moment), probes several times over about 2 s, and repairs only when every probe was refused.
 * 2. Prevention (start): at start-up and every 60 s, leftover terminal connections of an earlier CodeWorks are ended, and
 *    one probe looks for the stuck state.
 * 3. The Fix tmux button (routes/sessions.ts POST /api/tmux/repair): the whole repair, run by this server, so it works
 *    even when no Claude session can start.
 *
 * The repair, in order: end the leftover clients of this socket (only ones whose parent is gone: never one held by this
 * CodeWorks or by any other running program); probe until the server has finished exiting; if it still refuses, end the
 * one tmux server process that listens on this socket's path (found by the socket, never by name), only when it was
 * already running before the refusals began, has no live pane, and still refuses right before it is signalled, SIGTERM
 * then SIGKILL; probe until it says no server runs. Every step is logged (console.warn: the service's journal). Nothing here ever runs
 * `tmux kill-server`, touches another socket's server or clients, or another user's processes.
 */

/** What one probe (`tmux list-sessions`) found: an answering server, no server at all, a refused connection, or anything else. */
export type ProbeState = 'ok' | 'no-server' | 'refusing' | 'error';

export function probeStateOf(err: unknown): ProbeState {
  if (localNoServer(err)) return 'no-server';
  if (exitedUnexpectedly(err)) return 'refusing';
  return 'error';
}

/**
 * The path tmux uses for `-L <socket>`, as tmux 3.6 makes it: $TMUX_TMPDIR (when set and not empty) or /tmp, then
 * tmux-<uid>, with that folder's links resolved (tmux does realpath on it), then the socket name.
 */
export function tmuxSocketPath(socket: string, env: NodeJS.ProcessEnv = process.env, uid: number = process.getuid?.() ?? -1): string {
  const base = env.TMUX_TMPDIR ? env.TMUX_TMPDIR : '/tmp';
  let dir = path.join(base, `tmux-${uid}`);
  try { dir = fs.realpathSync(dir); } catch { /* not there yet: as written */ }
  return path.join(dir, socket);
}

/** __SO_ACCEPTCON in /proc/net/unix's Flags column: the socket is listening. */
const ACCEPTCON = 0x10000;

/**
 * The inodes of the listening Unix sockets bound to `sockPath`, from the text of /proc/net/unix (columns: Num RefCount
 * Protocol Flags Type St Inode Path). Only a listening one counts: a tmux server's, never a client's connection.
 */
export function listeningInodes(netUnix: string, sockPath: string): string[] {
  const out: string[] = [];
  for (const line of netUnix.split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 8) continue;
    if (!(parseInt(f[3], 16) & ACCEPTCON)) continue;
    if (f.slice(7).join(' ') === sockPath) out.push(f[6]);
  }
  return out;
}

/** One process, as /proc tells it. `startTime` (clock ticks after boot) tells a process from a later one given its number. */
export interface ProcEntry { pid: number; ppid: number; uid: number; state: string; startTime: string; argv: string[] }

/** One process from `root` (/proc, or a fake one in tests), or null when it is gone or can't be read. */
export function readProc(root: string, pid: number): ProcEntry | null {
  try {
    const stat = fs.readFileSync(path.join(root, String(pid), 'stat'), 'utf8');
    // The program name sits in parentheses and may itself hold spaces or ')': the fields start after the last ')'.
    const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const uid = /^Uid:\s+(\d+)/m.exec(fs.readFileSync(path.join(root, String(pid), 'status'), 'utf8'));
    const argv = fs.readFileSync(path.join(root, String(pid), 'cmdline'), 'utf8').split('\0');
    if (argv.at(-1) === '') argv.pop();
    if (!uid || rest.length < 20) return null;
    return { pid, ppid: Number(rest[1]), uid: Number(uid[1]), state: rest[0], startTime: rest[19], argv };
  } catch { return null; }
}

function pidsIn(root: string): number[] {
  try { return fs.readdirSync(root).filter((n) => /^\d+$/.test(n)).map(Number); } catch { return []; }
}

/** What each of a process's open files points at (socket:[123], /dev/ptmx...); empty when they can't be read. */
export function fdLinks(root: string, pid: number): string[] {
  const dir = path.join(root, String(pid), 'fd');
  let fds: string[];
  try { fds = fs.readdirSync(dir); } catch { return []; }
  return fds.flatMap((fd) => { try { return [fs.readlinkSync(path.join(dir, fd))]; } catch { return []; } });
}

/**
 * The session a tmux control-mode client of `socket` is attached to ('' when it names none), or null when `argv` is not
 * one: the program is tmux, its options give `-L <socket>` (or -L<socket>) and -C, it names no -S path, and its command is
 * attach-session (or its short form attach). Options that take a value (-L -S -f -c -T) are read as tmux reads them.
 */
export function controlClientSession(argv: readonly string[], socket: string): string | null {
  if (!argv.length || path.basename(argv[0]) !== 'tmux') return null;
  let sock: string | undefined;
  let control = false;
  let otherPath = false;
  let i = 1;
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { i++; break; }
    if (!a.startsWith('-') || a === '-') break;
    for (let j = 1; j < a.length; j++) {
      const ch = a[j];
      if ('LSfcT'.includes(ch)) {
        const value = a.length > j + 1 ? a.slice(j + 1) : argv[++i];
        if (ch === 'L') sock = value;
        if (ch === 'S') otherPath = true;
        break;
      }
      if (ch === 'C') control = true;
    }
  }
  const cmd = argv[i];
  if (cmd !== 'attach-session' && cmd !== 'attach') return null;
  if (!control || otherPath || sock !== socket) return null;
  const rest = argv.slice(i + 1);
  const t = rest.indexOf('-t');
  const target = t >= 0 ? rest[t + 1] ?? '' : rest.find((x) => x.startsWith('-t'))?.slice(2) ?? '';
  return target.replace(/^=/, '');
}

/** A tmux control-mode client of our socket that isn't this CodeWorks' own. */
export interface Leftover { pid: number; ppid: number; startTime: string; session: string }

/**
 * Whether a process whose parent is `ppid` has lost its parent: the parent is process 1 (a process whose parent ends is
 * handed to it), or a systemd that took it in the same way (a user's `systemd --user` does), or the parent is gone.
 */
export function parentGone(root: string, ppid: number): boolean {
  if (ppid <= 1) return true;
  const parent = readProc(root, ppid);
  if (!parent || parent.state === 'Z') return true;
  return path.basename(parent.argv[0] ?? '') === 'systemd';
}

/**
 * The leftover control clients of `socket`: this user's processes only (uid), each a control client of that socket
 * (controlClientSession), not a zombie, and only one whose parent is gone (parentGone): an earlier CodeWorks that started
 * it has ended, so it now hangs off process 1. A client whose parent still runs is never a leftover: this CodeWorks'
 * (`selfPid`: its open Terminal windows), a second CodeWorks' on the same socket (a dev server or a copy started by hand),
 * or any program attached with -C.
 */
export function leftoverClients(root: string, socket: string, uid: number, selfPid: number): Leftover[] {
  const out: Leftover[] = [];
  for (const pid of pidsIn(root)) {
    if (pid === selfPid || pid <= 1) continue;
    const p = readProc(root, pid);
    if (!p || p.uid !== uid || p.state === 'Z' || p.ppid === selfPid || !parentGone(root, p.ppid)) continue;
    const session = controlClientSession(p.argv, socket);
    if (session !== null) out.push({ pid, ppid: p.ppid, startTime: p.startTime, session });
  }
  return out;
}

/** A process that listens on the socket's path, with how many terminals (/dev/ptmx: one per live tmux pane) it holds open. */
export interface ServerProc { pid: number; startTime: string; terminals: number; children: number }

/**
 * The processes of this user that hold the listening socket bound at `sockPath` (by its inode in /proc/net/unix, matched
 * against each process's open files), and whose program is tmux. Positively identified: never found by name alone.
 */
export function socketServers(root: string, sockPath: string, uid: number): ServerProc[] {
  let netUnix: string;
  try { netUnix = fs.readFileSync(path.join(root, 'net', 'unix'), 'utf8'); } catch { return []; }
  const inodes = new Set(listeningInodes(netUnix, sockPath).map((n) => `socket:[${n}]`));
  if (!inodes.size) return [];
  const procs = pidsIn(root).map((pid) => readProc(root, pid)).filter((p): p is ProcEntry => !!p && p.uid === uid);
  const out: ServerProc[] = [];
  for (const p of procs) {
    if (p.state === 'Z' || !p.argv.length || path.basename(p.argv[0]) !== 'tmux') continue;
    const links = fdLinks(root, p.pid);
    if (!links.some((l) => inodes.has(l))) continue;
    out.push({ pid: p.pid, startTime: p.startTime, terminals: links.filter((l) => l === '/dev/ptmx' || l === '/dev/pts/ptmx').length, children: procs.filter((c) => c.ppid === p.pid).length });
  }
  return out;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Clock ticks per second in /proc/<pid>/stat's start time (Linux's USER_HZ, 100 on every architecture this runs on). */
const CLK_TCK = 100;

/** Now, in the clock ticks after boot that a process's start time is counted in (/proc/uptime), or null when unreadable. */
export function nowTicks(root: string): number | null {
  try {
    const up = parseFloat(fs.readFileSync(path.join(root, 'uptime'), 'utf8'));
    return Number.isFinite(up) ? Math.floor(up * CLK_TCK) : null;
  } catch { return null; }
}

/** What a repair did, for the log, the Fix tmux button and the tests. */
export interface RepairReport {
  trigger: 'command' | 'tick' | 'button';
  /** What the probes found before anything was done. */
  before: ProbeState;
  /** The socket refused every probe: tmux was stuck shutting down. */
  stuck: boolean;
  endedClients: Array<{ pid: number; session: string; how: string }>;
  /** The stuck server process, when it had to be ended; `leftPrograms`: its programs still running, whose sessions had ended. */
  serverEnded: { pid: number; how: string; leftPrograms: number } | null;
  /** Why the stuck server was not ended, when it wasn't. */
  notEnded?: string;
  /** What the probes found at the end. */
  after: ProbeState;
  /** tmux answers now: a server, or none (the next session starts a fresh one). */
  fixed: boolean;
  /** In plain words. */
  message: string;
}

export interface HealerOptions {
  socket: string;
  bin?: string;
  /** /proc, or a fake one (tests). */
  procRoot?: string;
  uid?: number;
  /** This CodeWorks' process: its own terminal connections are never ended. */
  selfPid?: number;
  env?: NodeJS.ProcessEnv;
  log?: (msg: string) => void;
  /** Timings (tests shorten them). */
  settleMs?: number;
  probes?: number;
  probeGapMs?: number;
  graceMs?: number;
  /** How long to wait for the server to finish exiting, after the leftovers or the server were ended. */
  answerWaitMs?: number;
  /** Sends a signal (tests may watch it); process.kill when left out. */
  kill?: (pid: number, sig: NodeJS.Signals) => void;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Repairs the tmux of one socket (see the top of this file). One repair runs at a time: a second ask while one runs gets
 * that one's report.
 */
export class TmuxHealer implements RefusalHealer {
  readonly socket: string;
  private readonly bin: string;
  private readonly root: string;
  private readonly uid: number;
  private readonly selfPid: number;
  private readonly env: NodeJS.ProcessEnv;
  private readonly log: (msg: string) => void;
  private readonly t: { settleMs: number; probes: number; probeGapMs: number; graceMs: number; answerWaitMs: number };
  private readonly kill: (pid: number, sig: NodeJS.Signals) => void;
  private running: Promise<RepairReport> | null = null;
  /** The last repair's report (the stuck state found, or anything ended), for anyone who asks later. */
  last: RepairReport | null = null;

  constructor(o: HealerOptions) {
    // Tests never reach CodeWorks' own tmux: a healer on the real socket under the test runner is refused outright.
    if (process.env.VITEST && o.socket === 'codeworks') throw new Error("Tests may not repair CodeWorks' own tmux socket");
    this.socket = o.socket;
    this.bin = o.bin ?? 'tmux';
    this.root = o.procRoot ?? '/proc';
    this.uid = o.uid ?? process.getuid?.() ?? -1;
    this.selfPid = o.selfPid ?? process.pid;
    this.env = o.env ?? process.env;
    this.log = o.log ?? ((m) => console.warn(m));
    this.t = { settleMs: o.settleMs ?? 1000, probes: o.probes ?? 4, probeGapMs: o.probeGapMs ?? 500, graceMs: o.graceMs ?? 1500, answerWaitMs: o.answerWaitMs ?? 3000 };
    this.kill = o.kill ?? ((pid, sig) => process.kill(pid, sig));
  }

  /** One `tmux list-sessions` on this socket. It never starts a server. */
  async probe(): Promise<ProbeState> {
    return await new Promise((resolve) => {
      execFile(this.bin, ['-L', this.socket, 'list-sessions', '-F', '#{session_name}'], { timeout: 5000, env: this.env }, (err, _stdout, stderr) => {
        // The callback form leaves tmux's words off the error (the promise form puts them on): they are added here.
        resolve(!err ? 'ok' : (err as { killed?: boolean }).killed ? 'error' : probeStateOf(Object.assign(err, { stderr: String(stderr) })));
      });
    });
  }

  /** Several probes, `probeGapMs` apart: 'refusing' only when every one was refused; else the first other answer. */
  private async probeSeveral(): Promise<ProbeState> {
    for (let i = 0; i < this.t.probes; i++) {
      if (i) await sleep(this.t.probeGapMs);
      const s = await this.probe();
      if (s !== 'refusing') return s;
    }
    return 'refusing';
  }

  /** Probe until the socket stops refusing or `ms` has passed. */
  private async untilAnswering(ms: number): Promise<ProbeState> {
    const until = Date.now() + ms;
    for (;;) {
      const s = await this.probe();
      if (s !== 'refusing' || Date.now() >= until) return s;
      await sleep(150);
    }
  }

  /** The leftover terminal connections of this socket now (leftoverClients). */
  leftovers(): Leftover[] {
    return leftoverClients(this.root, this.socket, this.uid, this.selfPid);
  }

  /**
   * End one process, only while it is still the one that was found (same start time: a number given to a new process is
   * left alone): SIGTERM, then SIGKILL after the grace period. Says which signal ended it, 'gone' when it had already
   * ended, or 'still running'.
   */
  private async end(pid: number, startTime: string): Promise<string> {
    const same = () => { const p = readProc(this.root, pid); return !!p && p.startTime === startTime && p.state !== 'Z'; };
    const waitGone = async (ms: number) => { const until = Date.now() + ms; while (same()) { if (Date.now() >= until) return false; await sleep(50); } return true; };
    if (!same()) return 'gone';
    try { this.kill(pid, 'SIGTERM'); } catch { return same() ? 'still running' : 'gone'; }
    if (await waitGone(this.t.graceMs)) return 'SIGTERM';
    try { this.kill(pid, 'SIGKILL'); } catch { /* gone in between */ }
    return (await waitGone(1500)) ? 'SIGKILL' : 'still running';
  }

  /** End every leftover terminal connection of this socket, logging each with why. */
  async endLeftovers(why: string): Promise<RepairReport['endedClients']> {
    const out: RepairReport['endedClients'] = [];
    for (const c of this.leftovers()) {
      const how = await this.end(c.pid, c.startTime);
      this.log(`tmux repair (${why}): ended a leftover terminal connection to tmux socket "${this.socket}": process ${c.pid} (session ${c.session || 'none'}), whose parent is gone (it now hangs off process ${c.ppid}), so it was left by an earlier CodeWorks run; result: ${how}`);
      if (how !== 'gone') out.push({ pid: c.pid, session: c.session, how });
    }
    return out;
  }

  /** Called by Tmux.tmux after a refused command: wait, look, repair when stuck. True when the socket answers now. */
  async afterRefusal(what: string): Promise<boolean> {
    return (await this.repair('command', what)).fixed;
  }

  /**
   * The repair (see the top of this file). 'command' first waits `settleMs`, since one refusal may be a server just
   * finishing its exit; 'button' and 'tick' also end leftover terminal connections when tmux is healthy (prevention).
   */
  async repair(trigger: RepairReport['trigger'], what = ''): Promise<RepairReport> {
    if (this.running) return await this.running;
    this.running = this.doRepair(trigger, what).finally(() => { this.running = null; });
    return await this.running;
  }

  private async doRepair(trigger: RepairReport['trigger'], what: string): Promise<RepairReport> {
    if (trigger === 'command') await sleep(this.t.settleMs);
    // When the refusals began (for the server check below): a server started after this can't be the stuck one.
    const refusedSince = nowTicks(this.root);
    const before = await this.probeSeveral();
    if (before !== 'refusing') {
      const endedClients = trigger === 'command' ? [] : await this.endLeftovers(trigger);
      const report: RepairReport = { trigger, before, stuck: false, endedClients, serverEnded: null, after: before, fixed: before === 'ok' || before === 'no-server', message: '' };
      report.message = messageOf(report);
      if (endedClients.length) this.last = report;
      return report;
    }
    this.log(`tmux repair (${trigger}${what ? `, after ${what}` : ''}): tmux socket "${this.socket}" refused ${plural(this.t.probes, 'connection', 'connections')} in a row ("server exited unexpectedly"): the server is stuck shutting down. Repairing.`);
    const endedClients = await this.endLeftovers(trigger);
    let after = await this.untilAnswering(this.t.answerWaitMs);
    let serverEnded: RepairReport['serverEnded'] = null;
    let notEnded: string | undefined;
    if (after === 'refusing') {
      const sockPath = tmuxSocketPath(this.socket, this.env, this.uid);
      const servers = socketServers(this.root, sockPath, this.uid);
      if (servers.length !== 1) notEnded = servers.length ? `more than one process listens on ${sockPath}` : `no process of this user listens on ${sockPath}`;
      // Only the server that was refusing all along: the stuck one may have finished exiting just now, and a fresh one,
      // started meanwhile by a New session, already listens (holding no terminal yet, since its first pane isn't made).
      else if (refusedSince === null) notEnded = "this CodeWorks couldn't read the clock (/proc/uptime) to tell the stuck tmux server from a new one";
      else if (Number(servers[0].startTime) >= refusedSince) notEnded = `the tmux server listening now (process ${servers[0].pid}) started after the refusals began, so it is a new one`;
      // An extra hint only (see the top of this file): a live pane is a terminal the server holds open, and such a server is
      // never ended.
      else if (servers[0].terminals > 0) notEnded = `the tmux server (process ${servers[0].pid}) still holds ${plural(servers[0].terminals, 'terminal', 'terminals')} open, so it may still have sessions`;
      else {
        const s = servers[0];
        // Once more, right before the signal: a server that answers now is not the stuck one.
        const now = await this.probe();
        if (now !== 'refusing') after = now;
        else {
          this.log(`tmux repair (${trigger}): ending the stuck tmux server of socket "${this.socket}", process ${s.pid} (found by its listening socket ${sockPath}, running since before the refusals began): it still refuses every connection, which tmux does only once it has destroyed every session to exit, and it holds no live pane; ${plural(s.children, 'program', 'programs')} it started are still running and are left alone`);
          const how = await this.end(s.pid, s.startTime);
          serverEnded = { pid: s.pid, how, leftPrograms: s.children };
          this.log(`tmux repair (${trigger}): stuck tmux server process ${s.pid}: ${how}`);
          after = await this.untilAnswering(this.t.answerWaitMs);
        }
      }
      if (notEnded) this.log(`tmux repair (${trigger}): the stuck tmux server was not ended: ${notEnded}`);
    }
    const report: RepairReport = { trigger, before, stuck: true, endedClients, serverEnded, ...(notEnded ? { notEnded } : {}), after, fixed: after === 'ok' || after === 'no-server', message: '' };
    report.message = messageOf(report);
    this.log(`tmux repair (${trigger}): ${report.fixed ? 'fixed' : 'NOT fixed'}: ${report.message}`);
    this.last = report;
    return report;
  }

  /**
   * Prevention, every `intervalMs` and once now: end leftover terminal connections of this socket, then one probe; a
   * refused probe runs the repair. Skipped while a repair runs. Returns a stop function.
   */
  start(intervalMs = 60_000): () => void {
    const tick = () => void this.tick().catch((e) => this.log(`tmux repair (tick): ${(e as Error).message}`));
    tick();
    const timer = setInterval(tick, intervalMs);
    timer.unref();
    return () => clearInterval(timer);
  }

  async tick(): Promise<void> {
    if (this.running) return;
    await this.endLeftovers('start-up and every minute');
    if ((await this.probe()) === 'refusing' && !this.running) await this.repair('tick');
  }
}

/** The report in plain words, for the Fix tmux button. */
export function messageOf(r: Pick<RepairReport, 'before' | 'stuck' | 'endedClients' | 'serverEnded' | 'notEnded' | 'after' | 'fixed'>): string {
  const parts: string[] = [];
  const n = r.endedClients.length;
  if (n) parts.push(`Ended ${plural(n, 'leftover terminal connection', 'leftover terminal connections')} from an earlier CodeWorks run.`);
  if (!r.stuck) {
    if (r.before === 'ok') parts.push(n ? 'tmux was answering normally.' : 'tmux is answering normally; nothing needed fixing.');
    else if (r.before === 'no-server') parts.push('No tmux was running; the next session starts a fresh one.');
    else parts.push("tmux didn't answer the check (it may be busy); nothing was changed. Try again in a moment.");
    return parts.join(' ');
  }
  if (r.serverEnded) parts.push(`tmux had no sessions left and was stuck shutting down, so it was ended (process ${r.serverEnded.pid}).`);
  else if (r.fixed) parts.push('tmux had no sessions left and was stuck shutting down; with the leftover connection gone it finished on its own.');
  if (r.fixed) parts.push(r.after === 'ok' ? 'tmux answers again.' : 'The next session starts a fresh tmux.');
  else parts.push(`tmux is stuck shutting down and still refuses every connection${r.notEnded ? `: ${r.notEnded}` : ''}. The service log has the details.`);
  return parts.join(' ');
}
