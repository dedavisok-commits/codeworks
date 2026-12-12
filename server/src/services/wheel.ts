import Database from 'better-sqlite3';
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { WebSocket } from 'ws';
import { DATA_DIR } from '../config.js';
import { PlainError } from '../lib/plainError.js';
import { findProcs, realProcs, type ProcSource } from '../lib/procs.js';
import { browsers, type WheelStart } from './browser.js';
import { SCREEN } from './xvfb.js';
import { chromeProgram, gpuSwitches } from './chromeProgram.js';

/**
 * Take the wheel (Dev Console window). Some sites refuse CodeWorks' Chrome at a "Verify you are human" check because
 * the Chrome is under remote control (the Playwright connection). So for that one step the user drives a plain Chrome
 * themselves: the same Chrome program and the same profile (so the login cookies carry over), started with no remote control
 * of any kind and not told anything that hides what it is, on the invisible screen CodeWorks already keeps. They see and use it
 * through a VNC viewer in the Dev Console window (noVNC), and hand it back when the check is done; CodeWorks' own Chrome
 * then opens the page they ended on and the console helper goes on.
 *
 * The pieces, and why they are safe:
 *  - BrowserHub closes its Chrome (keeping the invisible screen and the proxy that holds the CodeWorks-port gate)
 *    and launches nothing while the wheel is held.
 *  - The plain Chrome gets the proxy by flag, so the gate stays in force for it too, and no extensions (an extension's proxy
 *    setting would outrank the flag) and no Cast/DIAL discovery (LAN multicast that goes round the proxy).
 *  - x11vnc shows the whole screen. It has no password, so it listens on NO network address at all: only on a unix socket inside
 *    a private folder (mode 0700, made fresh each time and removed after). The one way to that socket is the /ws/wheel
 *    websocket (ws.ts), which has the same login, origin and sign-out checks as every other socket and only opens for the
 *    (project, job) that holds the wheel. The socket's path never leaves this file: not in a log, a reply or an error.
 *  - The screen's key file is read by x11vnc by path; it is not copied, logged or sent.
 *  - Both programs are started through `setpriv --pdeathsig KILL`, so a hard kill of CodeWorks (OOM, SIGKILL) takes them with it;
 *    a pid file lets the next start reap anything that still runs (reapLeftovers), and stale folders are deleted.
 *  - It ends by itself: 15 minutes with no input, 15 minutes with nobody watching, Chrome closing, x11vnc dying, the job
 *    ending, or CodeWorks shutting down (nothing is left running).
 *  - Only fixed plain sentences reach the web; what Node or a program said stays in the log (without the socket path).
 * Spawning, the clock, /proc and the history reading are injectable (WheelDeps), so the tests use fakes.
 */

export type WheelPhase = 'taking' | 'held' | 'returning';
/** What the Dev Console is told about a job: the phase, or the last error of a take that failed / a hand-back that could not reopen the page. */
export interface WheelInfo { state?: WheelPhase; error?: string }

export const IDLE_MS = 15 * 60_000;
const TICK_MS = 30_000;
const ERROR_KEEP = 20;
/**
 * The screen is shown whole (a popup can land anywhere on it), and the plain Chrome's window fills it exactly. Its pages lay out as
 * in a 1920x1080 window at device scale factor 2, so text is big enough to read on a tablet. Chrome reads --window-size in
 * device-independent pixels (it multiplies them by the scale factor), so the window is asked for at the screen's size divided by
 * the scale: asking for the screen's own size made a window twice as wide and tall as the screen, and only its top-left quarter
 * showed (2026-11-11: the page shifted and nothing on it could be seen or clicked).
 */
export { SCREEN };
export const SCALE = 2;
export const WINDOW = { w: SCREEN.w / SCALE, h: SCREEN.h / SCALE };
export const SETPRIV = '/usr/bin/setpriv';

/** What the wheel asks of the browser hub (BrowserHub implements it; tests use a fake). */
export interface WheelHost {
  startWheel(key: string): Promise<WheelStart>;
  endWheel(): void;
  releaseDisplay(): void;
  chromeGone(): Promise<void>;
}

export interface WheelDeps {
  host: WheelHost;
  spawn(cmd: string, args: string[], env: NodeJS.ProcessEnv): ChildProcess;
  connect(socketPath: string): net.Socket;
  /** The folder the private per-take folders are made in. */
  baseDir: string;
  chromePath(): string;
  vncPath: string;
  haveVnc(): boolean;
  /** `setpriv` when it exists (programs are then started to die with CodeWorks), else null. */
  setpriv: string | null;
  /** /proc, for finding leftovers exactly. */
  procs: ProcSource;
  /** The address of the newest top-level page visit in the profile's history since `sinceMs`, or null. */
  lastUrl(profileDir: string, sinceMs: number): string | null;
  now(): number;
  /** Idle limit, and how often it is checked. */
  idleMs: number;
  tickMs: number;
  /** How long a program gets to quit on SIGTERM before SIGKILL (Chrome flushes its profile in that time). */
  termMs: number;
  /** How long Chrome must stay up after starting to count as started. */
  graceMs: number;
  /** How long Chrome is left running after the hand back is asked for, so it saves the page it is on (see leave). */
  settleMs: number;
  /** How long x11vnc gets to make its socket. */
  socketMs: number;
  /** Where CodeWorks' log lines go (details of what failed; never to the web). */
  log(message: string): void;
}

/** Web addresses in a log line keep only their origin and path: a query or fragment can carry a sign-in code or token. */
export function logSafeUrls(text: string): string {
  return text.replace(/\b(https?:\/\/[^\s?#"'<>]*)[?#][^\s"'<>]*/gi, '$1?…');
}

/** A refusal with the HTTP status the route answers with; its message is a plain sentence. */
export class WheelError extends PlainError {}

export const WHEEL_NEEDS_X11VNC = "Taking the wheel needs x11vnc (the program that shares the invisible screen), and it isn't installed on this machine. Install it with `sudo apt install x11vnc`, then try again.";
const START_FAILED = "The wheel could not start. The details are in CodeWorks' log.";
const REOPEN_FAILED = "The job's page could not be opened again. The helper's next look opens it again.";
const RETURN_FAILED = "Handing back went wrong. The details are in CodeWorks' log.";

/** An address that may go on a command line: a web page only (Chrome treats anything else, or a leading dash, as something other than a page). */
export function webUrl(u: unknown): string | null {
  if (typeof u !== 'string') return null;
  try { const x = new URL(u); return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : null; } catch { return null; }
}

/**
 * The arguments of the plain Chrome: the profile, the proxy gate, no extensions or Cast discovery, one window filling the whole
 * screen at device scale 2 (WINDOW is in device-independent pixels); no remote control and no disguise. WebGL on the graphics
 * chip when the hub's Chrome uses it too (s.gpu), so a site sees the same browser before and after the wheel. `--` ends the
 * switches, so the address can't be read as one.
 */
export function chromeArgs(s: WheelStart, url: string): string[] {
  const page = webUrl(url);
  if (!page) throw new PlainError('The page to open is not a web address.', 502);
  const gpu = gpuSwitches(!!s.gpu);
  return [
    `--user-data-dir=${s.profileDir}`, '--password-store=basic', '--no-first-run', '--no-default-browser-check', '--disable-dev-shm-usage',
    `--proxy-server=${s.proxyUrl}`, '--proxy-bypass-list=<-loopback>', '--disable-extensions', '--disable-features=MediaRouter,DialMediaRouteProvider',
    '--window-position=0,0', `--window-size=${WINDOW.w},${WINDOW.h}`, `--force-device-scale-factor=${SCALE}`,
    ...(gpu.features.length ? [`--enable-features=${gpu.features.join(',')}`] : []), ...gpu.args,
    ...(s.sandboxed ? [] : ['--no-sandbox']), '--', page,
  ];
}

/**
 * The arguments of x11vnc: only the unix socket, no password, the whole screen, no remote control or commands. Found by trying
 * (this build, Ubuntu's x11vnc 0.9.17), because its own help is wrong about it:
 *  - `-rfbport 0` alone does NOT switch the network off: x11vnc still listens on [::]:5900, for the whole LAN, with no password.
 *  - `-rfbportv6 -1` with `-no6` does: `ss` then shows no listener of x11vnc at all, before or after a viewer has come and gone.
 *  - `-noipv6` brings the [::]:5900 listener back, so it is not used.
 *  - `-localhost` (or `-allow`) is not used: it makes x11vnc check the client's IP address, and a unix-socket client has none
 *    ("denying client: localhost does not match 127.0.0.1"), so every viewer would be refused.
 * The live test checks the listeners and completes a whole handshake through the bridge.
 */
export function vncArgs(s: WheelStart, socket: string): string[] {
  return [
    '-norc', '-display', s.display, '-auth', s.auth, '-rfbport', '0', '-rfbportv6', '-1', '-unixsock', socket, '-no6',
    '-nopw', '-forever', '-shared', '-noremote', '-nocmds', '-quiet',
  ];
}

const CHROME_EPOCH_MS = 11_644_473_600_000;

/**
 * The newest top-level page the profile's history holds since `sinceMs`. Chrome keeps History in WAL mode, so the file and its
 * -wal are copied together into a private folder and the copy is opened (the copy is read, never the live file, which Chrome
 * locks while it runs). Frames inside pages (transition types 3 and 4) are skipped, and so is anything that is not a web page.
 * Null when nothing qualifies or the file can't be read. Chrome writes History about every 10 seconds, so a short visit may not
 * be in it yet: lastSession is asked first.
 */
export function lastVisit(profileDir: string, sinceMs: number): string | null {
  const src = path.join(profileDir, 'Default', 'History');
  let dir = '';
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwhist-'));
    const copy = path.join(dir, 'History');
    fs.copyFileSync(src, copy);
    try { fs.copyFileSync(`${src}-wal`, `${copy}-wal`); } catch { /* none: the file was fully written */ }
    const db = new Database(copy, { fileMustExist: true });
    try {
      const rows = db.prepare('SELECT u.url AS url FROM visits v JOIN urls u ON u.id = v.url WHERE v.visit_time >= ? AND (v.transition & 255) NOT IN (3, 4) ORDER BY v.visit_time DESC, v.id DESC LIMIT 30')
        .all((sinceMs + CHROME_EPOCH_MS) * 1000) as Array<{ url: string }>;
      return rows.find((r) => /^https?:\/\//i.test(r.url))?.url ?? null;
    } finally { db.close(); }
  } catch { return null; } finally { if (dir) fs.rmSync(dir, { recursive: true, force: true }); }
}

/**
 * The page a Chrome session file (Chrome's own "restore my tabs" record, SNSS) ends on: each command is a 2-byte size, a 1-byte
 * id and a payload. Command 6 (update tab navigation) holds a tab's number, the navigation's index and its address; 7 selects a
 * navigation; 5 closes a tab. The answer is the selected navigation of the tab touched last. Null when the file isn't one or
 * ends nowhere on the web.
 */
export function sessionEnd(buf: Buffer): string | null {
  if (buf.length < 8 || buf.toString('latin1', 0, 4) !== 'SNSS') return null;
  const tabs = new Map<number, { navs: Map<number, string>; selected: number | null; newest: number }>();
  let last: number | null = null;
  const tab = (id: number) => { let t = tabs.get(id); if (!t) { t = { navs: new Map(), selected: null, newest: -1 }; tabs.set(id, t); } return t; };
  for (let pos = 8; pos + 3 <= buf.length;) {
    const size = buf.readUInt16LE(pos);
    if (size < 1 || pos + 2 + size > buf.length) break;
    const id = buf[pos + 2];
    const p = buf.subarray(pos + 3, pos + 2 + size);
    pos += 2 + size;
    if (id === 6 && p.length >= 16) { // pickle size, tab, index, address length, address
      const t = p.readInt32LE(4), index = p.readInt32LE(8), len = p.readInt32LE(12);
      if (len < 0 || len > 8192 || 16 + len > p.length) continue;
      const e = tab(t);
      e.navs.set(index, p.toString('utf8', 16, 16 + len));
      e.newest = index;
      last = t;
    } else if (id === 7 && p.length >= 8) {
      const t = p.readInt32LE(0);
      tab(t).selected = p.readInt32LE(4);
      last = t;
    } else if (id === 5 && p.length >= 4) {
      const t = p.readInt32LE(0);
      tabs.delete(t);
      if (last === t) last = null;
    }
  }
  if (last === null) return null;
  const e = tabs.get(last);
  const url = e?.navs.get(e.selected ?? e.newest);
  return url && /^https?:\/\//i.test(url) ? url : null;
}

/** The page the newest session file of the profile (touched since `sinceMs`) ends on; Chrome writes it within a couple of seconds and again as it quits. */
export function lastSession(profileDir: string, sinceMs: number): string | null {
  try {
    const dir = path.join(profileDir, 'Default', 'Sessions');
    const files = fs.readdirSync(dir).filter((f) => /^(Session|Tabs)_\d+$/.test(f))
      .map((f) => ({ f, at: fs.statSync(path.join(dir, f)).mtimeMs })).filter((x) => x.at >= sinceMs - 1000).sort((a, b) => b.at - a.at);
    for (const x of files) {
      const url = sessionEnd(fs.readFileSync(path.join(dir, x.f)));
      if (url) return url;
    }
  } catch { /* no session files */ }
  return null;
}

/** The address he ended on: the session file (fresh), else the history. */
export function endedOn(profileDir: string, sinceMs: number): string | null { return lastSession(profileDir, sinceMs) ?? lastVisit(profileDir, sinceMs); }

/** What the wheel needs from the job: its tab key, start address, whether it still runs, and how to open its page again. */
export interface TakeOptions {
  jobId: string; project: string; key: string; jobUrl: string;
  running(): boolean;
  reopen(url: string): Promise<void>;
}

interface Held {
  o: TakeOptions;
  state: WheelPhase;
  /** The address recorded when the wheel was taken (a web address). */
  taken: string | null;
  startedAt: number;
  profileDir: string;
  dir: string | null;
  socket: string | null;
  chrome: ChildProcess | null;
  chromeAt: number;
  vnc: ChildProcess | null;
  viewers: Set<WebSocket>;
  lastActive: number;
  lastViewer: number;
  taking: Promise<void> | null;
  returning: Promise<void> | null;
  timer: ReturnType<typeof setInterval> | null;
  /** Set while the wheel is being taken apart: the programs' exits are expected then. */
  leaving: boolean;
  /** The hub gave up its Chrome (startWheel returned): only then is there a page to open again. */
  startedOk: boolean;
  /** It was up and shown at some point (a start that failed was never held). */
  held: boolean;
}

/** What the pid file holds: who started the programs, and what they are, so a later start can verify and reap them. */
interface PidFile { owner: number; vnc?: number; chrome?: number; profile?: string; chromePath?: string }

const exited = (p: ChildProcess | null) => !p || p.exitCode !== null || p.signalCode !== null;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const keyOf = (project: string, jobId: string) => `${project}\n${jobId}`;

function realDeps(): WheelDeps {
  return {
    host: browsers,
    spawn: (cmd, args, env) => nodeSpawn(cmd, args, { env, stdio: 'ignore' }),
    connect: (p) => net.connect(p),
    baseDir: path.join(DATA_DIR, 'wheel'),
    chromePath: () => chromeProgram(), // the hub's own program: the profile must never be opened by an older Chrome than the one that used it last (the hub's launch checks that)
    vncPath: '/usr/bin/x11vnc',
    haveVnc: () => fs.existsSync('/usr/bin/x11vnc'),
    setpriv: fs.existsSync(SETPRIV) ? SETPRIV : null,
    procs: realProcs,
    lastUrl: endedOn,
    now: () => Date.now(),
    idleMs: IDLE_MS, tickMs: TICK_MS, termMs: 10_000, graceMs: 700, settleMs: 3000, socketMs: 8000,
    log: (m) => console.warn(m),
  };
}

export class Wheel {
  private cur: Held | null = null;
  private errors = new Map<string, string>();
  private listener: ((e: { jobId: string; project: string }) => void) | null = null;
  private deps: WheelDeps;

  constructor(deps: Partial<WheelDeps> = {}) { this.deps = { ...realDeps(), ...deps }; }

  /** Told whenever a job's wheel state changes (the route turns it into a console_job message so the windows read the jobs again). */
  onChange(fn: (e: { jobId: string; project: string }) => void) { this.listener = fn; }
  private tell(jobId: string, project: string) { try { this.listener?.({ jobId, project }); } catch { /* a listener never breaks the wheel */ } }

  /** Somebody has the wheel (any job of any project): the browser is theirs, the console helper waits. */
  active(): boolean { return !!this.cur; }
  /** Who has it. */
  holder(): { project: string; jobId: string } | null { return this.cur ? { project: this.cur.o.project, jobId: this.cur.o.jobId } : null; }
  private mine(project: string, jobId: string): Held | null { return this.cur && this.cur.o.project === project && this.cur.o.jobId === jobId ? this.cur : null; }
  /** This job of this project holds the wheel and the screen can be watched. (Job numbers repeat from project to project: both must match.) */
  holds(project: string, jobId: string): boolean { return this.mine(project, jobId)?.state === 'held'; }

  /** The wheel state of a job for the window: its phase, or the last error of its wheel. */
  infoFor(project: string, jobId: string): WheelInfo | undefined {
    const e = this.errors.get(keyOf(project, jobId));
    const h = this.mine(project, jobId);
    if (h) return { state: h.state, ...(e ? { error: e } : {}) };
    return e ? { error: e } : undefined;
  }

  private fail(o: TakeOptions, message: string) {
    const k = keyOf(o.project, o.jobId);
    this.errors.delete(k);
    this.errors.set(k, message);
    while (this.errors.size > ERROR_KEEP) this.errors.delete(this.errors.keys().next().value as string);
  }

  /** What went wrong, for CodeWorks' log only: the socket folder and the wheel folder are never written out. */
  private note(what: string, e: unknown, h?: Held | null) {
    let text = e instanceof Error ? `${(e as NodeJS.ErrnoException).code ?? e.name}: ${e.message}` : String(e);
    for (const d of [h?.dir, this.deps.baseDir]) if (d) text = text.split(d).join('<wheel folder>');
    text = logSafeUrls(text);
    try { this.deps.log(`Take the wheel: ${what}: ${text}`); } catch { /* logging never breaks the wheel */ }
  }

  /** The user takes the wheel: resolves once the plain Chrome is up and can be watched; throws a plain sentence (and has put everything back) when it can't. */
  async take(o: TakeOptions): Promise<void> {
    if (this.cur) throw new WheelError(this.mine(o.project, o.jobId) ? 'You already have the wheel for this job.' : 'The wheel is already taken for another job. Hand it back first.');
    if (!this.deps.haveVnc()) { this.fail(o, WHEEL_NEEDS_X11VNC); this.tell(o.jobId, o.project); throw new WheelError(WHEEL_NEEDS_X11VNC, 503); }
    this.errors.delete(keyOf(o.project, o.jobId));
    const h: Held = {
      o, state: 'taking', taken: null, startedAt: this.deps.now(), profileDir: '', dir: null, socket: null, chrome: null, chromeAt: 0, vnc: null, viewers: new Set(),
      lastActive: this.deps.now(), lastViewer: this.deps.now(), taking: null, returning: null, timer: null, leaving: false, startedOk: false, held: false,
    };
    this.cur = h;
    this.tell(o.jobId, o.project);
    h.taking = this.start(h);
    try { await h.taking; } catch (e) {
      // Plain sentences (this file's own and the browser's) go to the web as they are; anything else (a Node error with a path in it) only to the log.
      const plain = e instanceof PlainError;
      if (!plain) this.note('could not start', e, h);
      const message = plain ? (e as PlainError).message : START_FAILED;
      // Whatever got as far as it did is taken apart, and the job's page is opened again where it was.
      await this.leave(h, message);
      throw plain ? e : new WheelError(message, 502);
    } finally { h.taking = null; }
  }

  /** Starts a program so it dies with CodeWorks (setpriv --pdeathsig KILL) when setpriv is there. */
  private launch(cmd: string, args: string[], env: NodeJS.ProcessEnv): ChildProcess {
    const sp = this.deps.setpriv;
    return sp ? this.deps.spawn(sp, ['--pdeathsig', 'KILL', '--', cmd, ...args], env) : this.deps.spawn(cmd, args, env);
  }

  private get pidFile() { return path.join(this.deps.baseDir, 'wheel.pids'); }
  private writePids(h: Held) {
    const info: PidFile = { owner: process.pid, vnc: h.vnc?.pid, chrome: h.chrome?.pid, profile: h.profileDir, chromePath: this.deps.chromePath() };
    try { fs.writeFileSync(this.pidFile, JSON.stringify(info), { mode: 0o600 }); } catch (e) { this.note('pid file', e, h); }
  }

  private async start(h: Held) {
    const o = h.o;
    const s = await this.deps.host.startWheel(o.key);
    h.startedOk = true;
    h.profileDir = s.profileDir;
    h.taken = webUrl(s.url) ?? webUrl(o.jobUrl);
    if (!h.taken) throw new PlainError('This job has no web address to open.', 502);
    fs.mkdirSync(this.deps.baseDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(this.deps.baseDir, 0o700);
    h.dir = fs.mkdtempSync(path.join(this.deps.baseDir, 'w-')); // 0700, new each time
    h.socket = path.join(h.dir, 'vnc.sock');
    if (Buffer.byteLength(h.socket) > 100) throw new PlainError("This machine's data folder path is too long for the screen sharing.", 502);
    h.chromeAt = this.deps.now();
    const env = { ...process.env, DISPLAY: s.display, XAUTHORITY: s.auth };
    h.chrome = this.launch(this.deps.chromePath(), chromeArgs(s, h.taken), env);
    h.chrome.once('error', (e) => this.note('Chrome', e, h));
    h.chrome.once('exit', () => { if (!h.leaving && h.state === 'held') void this.giveBack(o.project, o.jobId, 'Chrome was closed.').catch(() => undefined); });
    h.vnc = this.launch(this.deps.vncPath, vncArgs(s, h.socket), { ...process.env, XAUTHORITY: s.auth });
    h.vnc.once('error', (e) => this.note('x11vnc', e, h));
    h.vnc.once('exit', () => { if (!h.leaving && h.state === 'held') { this.fail(o, 'The screen sharing stopped, so the wheel was handed back.'); void this.giveBack(o.project, o.jobId, 'x11vnc stopped.').catch(() => undefined); } });
    this.writePids(h);
    // Up when the socket is there, both programs run, and Chrome has stayed up a moment (one that dies at once is a failed start).
    const end = this.deps.now() + this.deps.socketMs;
    for (;;) {
      if (exited(h.vnc)) throw new PlainError('The screen sharing (x11vnc) did not start.', 502);
      if (exited(h.chrome)) throw new PlainError("Chrome didn't start.", 502);
      if (fs.existsSync(h.socket) && this.deps.now() - h.chromeAt >= this.deps.graceMs) break;
      if (this.deps.now() > end) throw new PlainError('The screen sharing (x11vnc) did not come up in time.', 502);
      await sleep(25);
    }
    try { fs.chmodSync(h.socket, 0o600); } catch { /* the folder is private anyway */ }
    h.state = 'held';
    h.held = true;
    h.lastActive = h.lastViewer = this.deps.now();
    h.timer = setInterval(() => this.check(h), this.deps.tickMs);
    h.timer.unref();
    this.tell(o.jobId, o.project);
  }

  /** The 15-minute limits: no input from the user (the window's activity pings), or nobody watching. */
  private check(h: Held) {
    if (this.cur !== h || h.state !== 'held') return;
    const now = this.deps.now();
    if (h.viewers.size > 0) h.lastViewer = now;
    const o = h.o;
    if (now - h.lastActive >= this.deps.idleMs) { this.fail(o, 'The wheel was handed back after 15 minutes without any input.'); void this.giveBack(o.project, o.jobId, 'idle').catch(() => undefined); }
    else if (now - h.lastViewer >= this.deps.idleMs) { this.fail(o, 'The wheel was handed back after 15 minutes with nobody watching.'); void this.giveBack(o.project, o.jobId, 'unwatched').catch(() => undefined); }
  }

  /** The window saw the user use the screen (it sends this at most every 30 s). */
  activity(project: string, jobId: string): boolean {
    const h = this.mine(project, jobId);
    if (!h || h.state !== 'held') return false;
    h.lastActive = this.deps.now();
    return true;
  }

  /**
   * A viewer (the /ws/wheel socket of the Dev Console) is joined to the screen: its binary frames go to x11vnc's unix socket and
   * back. Returns false, touching nothing, unless this job of this project holds the wheel.
   */
  attach(ws: WebSocket, project: string, jobId: string): boolean {
    const h = this.mine(project, jobId);
    if (!h || h.state !== 'held' || !h.socket) return false;
    let sock: net.Socket;
    try { sock = this.deps.connect(h.socket); } catch { return false; }
    h.viewers.add(ws);
    h.lastViewer = this.deps.now();
    const drop = () => {
      h.viewers.delete(ws);
      h.lastViewer = this.deps.now();
      sock.destroy();
      try { if (ws.readyState === 1 || ws.readyState === 0) ws.close(4410, 'The screen sharing ended'); } catch { /* gone */ }
    };
    sock.on('data', (d) => {
      if (ws.readyState !== 1) return;
      ws.send(d, { binary: true }, () => { if (sock.isPaused() && ws.bufferedAmount < 1024 * 1024) sock.resume(); });
      if (ws.bufferedAmount > 4 * 1024 * 1024) sock.pause();
    });
    sock.on('error', () => drop());
    sock.on('close', () => drop());
    ws.on('message', (data, isBinary) => {
      if (!isBinary || sock.destroyed) return;
      const bufs = Array.isArray(data) ? data : [data as Buffer | ArrayBuffer];
      for (const b of bufs) sock.write(Buffer.isBuffer(b) ? b : Buffer.from(b));
    });
    ws.on('close', () => { h.viewers.delete(ws); h.lastViewer = this.deps.now(); sock.destroy(); });
    ws.on('error', () => ws.terminate());
    return true;
  }

  /** The user hands the wheel back (or it ends by itself): resolves when CodeWorks' own Chrome is back on the page they ended on. */
  async giveBack(project: string, jobId: string, why = 'handed back'): Promise<void> {
    const h = this.mine(project, jobId);
    if (!h) throw new WheelError('Nobody has the wheel for this job.', 409);
    if (h.returning) return h.returning;
    if (h.taking) await h.taking.catch(() => undefined);
    if (this.cur !== h) return; // the take failed and took everything apart
    return this.leave(h, why);
  }

  /** The job left 'approved' (finished, stopped, its session ended): its wheel, if it has one, is handed back without opening its page. */
  jobEnded(project: string, jobId: string): void {
    if (this.mine(project, jobId)) void this.giveBack(project, jobId, 'the job ended').catch(() => undefined);
  }

  /** Takes the wheel apart: viewers off, x11vnc and Chrome quit (Chrome gets time to save its profile), the page they ended on read, CodeWorks' Chrome back on it. */
  private leave(h: Held, why: string): Promise<void> {
    if (h.returning) return h.returning;
    void why;
    const startError = h.held ? undefined : why;
    h.state = 'returning';
    h.leaving = true;
    this.tell(h.o.jobId, h.o.project);
    h.returning = (async () => {
      let problem = startError;
      try {
        if (h.timer) clearInterval(h.timer);
        for (const v of [...h.viewers]) { try { v.close(4410, 'The wheel was handed back'); } catch { /* gone */ } }
        h.viewers.clear();
        await this.stop(h.vnc, 2000);
        // Chrome saves the page it is on about 2.5 seconds after it changes (its session file), and not at all when it is told to quit
        // at once: a moment's wait is what lets the page they ended on be read afterwards.
        if (h.held && !exited(h.chrome) && this.deps.settleMs > 0) await Promise.race([sleep(this.deps.settleMs), new Promise<void>((r) => h.chrome?.once('exit', () => r()))]);
        await this.stop(h.chrome, this.deps.termMs);
        if (h.startedOk) { try { await this.deps.host.chromeGone(); } catch (e) { this.note('waiting for Chrome to go', e, h); } }
        let url = h.taken;
        if (h.startedOk && h.chrome) { try { url = webUrl(this.deps.lastUrl(h.profileDir, h.chromeAt)) ?? h.taken; } catch { /* the recorded address stays */ } }
        if (h.dir) fs.rmSync(h.dir, { recursive: true, force: true });
        fs.rmSync(this.pidFile, { force: true });
        this.deps.host.endWheel(); // (a start that failed early has cleared the hub's flag already: harmless twice)
        if (h.startedOk && h.o.running()) {
          const tries = [url, h.taken, webUrl(h.o.jobUrl)].filter((u, i, a): u is string => !!u && a.indexOf(u) === i);
          let opened = false;
          for (const u of tries) { try { await h.o.reopen(u); opened = true; break; } catch (e) { this.note('opening the job page again', e, h); } }
          if (!opened) problem ??= REOPEN_FAILED;
        }
      } catch (e) {
        this.note('handing back', e, h);
        problem ??= RETURN_FAILED;
      } finally {
        try { this.deps.host.releaseDisplay(); } catch { /* nothing to release */ }
        if (problem) this.fail(h.o, problem);
        if (this.cur === h) this.cur = null;
        this.tell(h.o.jobId, h.o.project);
      }
    })();
    return h.returning;
  }

  private async stop(p: ChildProcess | null, termMs: number) {
    if (!p || exited(p)) return;
    const done = new Promise<void>((r) => p.once('exit', () => r()));
    try { p.kill('SIGTERM'); } catch { /* gone */ }
    await Promise.race([done, sleep(termMs)]);
    if (!exited(p)) {
      try { p.kill('SIGKILL'); } catch { /* gone */ }
      await Promise.race([done, sleep(2000)]);
    }
  }

  /**
   * CodeWorks is shutting down: the viewers, x11vnc and the plain Chrome end (Chrome gets its SIGTERM time to save the cookies of
   * the check), the private folder goes; CodeWorks' own Chrome is not started again. At most about 7 seconds with the defaults.
   */
  async shutdown(): Promise<void> {
    const h = this.cur;
    if (!h) return;
    h.leaving = true;
    if (h.taking) await h.taking.catch(() => undefined);
    if (h.timer) clearInterval(h.timer);
    for (const v of [...h.viewers]) { try { v.terminate(); } catch { /* gone */ } }
    h.viewers.clear();
    await this.stop(h.vnc, 1500);
    await this.stop(h.chrome, Math.min(this.deps.termMs, 5000));
    if (h.dir) fs.rmSync(h.dir, { recursive: true, force: true });
    fs.rmSync(this.pidFile, { force: true });
    try { this.deps.host.endWheel(); } catch { /* going away anyway */ }
    if (this.cur === h) this.cur = null;
  }

  /** The process is exiting without a clean shutdown: the programs get SIGKILL and the folder goes (synchronous, best effort). */
  killNow() {
    const h = this.cur;
    if (!h) return;
    for (const p of [h.vnc, h.chrome]) { try { if (p && !exited(p)) p.kill('SIGKILL'); } catch { /* gone */ } }
    try { if (h.dir) fs.rmSync(h.dir, { recursive: true, force: true }); } catch { /* gone */ }
    try { fs.rmSync(this.pidFile, { force: true }); } catch { /* gone */ }
  }

  /**
   * At start: a CodeWorks that was killed hard (OOM, SIGKILL) may have left x11vnc (it has no password) and the signed-in plain
   * Chrome running, and its private folders behind. Only programs that are verified exactly are killed: x11vnc whose socket is in
   * this wheel folder, and Chrome (the program the pid file names) on the profile the pid file names. Then the folders go.
   */
  reapLeftovers(): void {
    if (this.cur) return;
    const base = this.deps.baseDir;
    const kill = (pids: number[]) => { for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } };
    kill(findProcs(this.deps.vncPath, (argv) => { const i = argv.indexOf('-unixsock'); return i >= 0 && (argv[i + 1] ?? '').startsWith(`${base}${path.sep}w-`); }, this.deps.procs));
    let info: PidFile | null = null;
    try { info = JSON.parse(fs.readFileSync(this.pidFile, 'utf8')) as PidFile; } catch { /* none */ }
    if (info && typeof info.chromePath === 'string' && typeof info.profile === 'string' && info.profile) {
      const profile = info.profile;
      kill(findProcs(info.chromePath, (argv) => argv.includes(`--user-data-dir=${profile}`) && !argv.some((a) => a.startsWith('--remote-debugging')), this.deps.procs));
    }
    try {
      for (const n of fs.readdirSync(base)) if (/^w-/.test(n)) fs.rmSync(path.join(base, n), { recursive: true, force: true });
      fs.rmSync(this.pidFile, { force: true });
    } catch { /* no wheel folder yet */ }
  }
}

/** The one wheel of this process. */
export const wheel = new Wheel();
process.on('exit', () => wheel.killNow());
