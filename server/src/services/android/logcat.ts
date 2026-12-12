import crypto from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { WebSocket } from 'ws';
import { adb, adbSpawn, flatText, PACKAGE_RE } from './adb.js';

/**
 * The Logcat window: one `adb logcat` child per phone, shared by every window watching it, ended when the last one
 * leaves. Lines go out in batches every 200 ms. Crashes (AndroidRuntime "FATAL EXCEPTION") and ANRs (ActivityManager
 * "ANR in") are picked out here, sent as their own messages and recorded in the Error inbox.
 */

export type Level = 'V' | 'D' | 'I' | 'W' | 'E' | 'F' | 'A';
export interface LogLine { ts: string; pid: number; tid: number; level: Level; tag: string; msg: string }
export interface Crash { id: string; kind: 'crash' | 'anr'; package: string; pid: number; ts: string; lines: LogLine[] }

const MAX_MSG = 4000;
const BATCH_MAX = 2000;
const BACKLOG = 300;
const CRASH_MAX_LINES = 300;
const CRASH_IDLE_MS = 500;
/** A viewer whose socket has this much unsent is skipped (as the Browser stream does), and told what it missed later. */
export const LOGCAT_BUFFER_CAP = 4 * 1024 * 1024;

/** One `-v threadtime` line: "MM-DD HH:MM:SS.mmm  PID  TID L TAG: message". Separators ("--------- beginning of") → null. */
export function parseLogcatLine(raw: string): LogLine | null {
  const s = raw.replace(/\r$/, '');
  if (!s.trim() || /^-{3,} beginning of /.test(s)) return null;
  // The s flag: a message may hold U+2028/2029, which '.' would not cross (flatText turns them into spaces).
  const m = /^(\d\d-\d\d \d\d:\d\d:\d\d\.\d{3})\s+(\d+)\s+(\d+)\s+([VDIWEFA])\s+(.*?)\s*: (.*)$/s.exec(s) ??
    /^(\d\d-\d\d \d\d:\d\d:\d\d\.\d{3})\s+(\d+)\s+(\d+)\s+([VDIWEFA])\s+(.*?)\s*:()$/s.exec(s);
  if (!m) return { ts: '', pid: 0, tid: 0, level: 'I', tag: '', msg: flatText(s, MAX_MSG) };
  return { ts: m[1], pid: Number(m[2]), tid: Number(m[3]), level: m[4] as Level, tag: flatText(m[5], 100), msg: flatText(m[6], MAX_MSG) };
}

interface Open { kind: 'crash' | 'anr'; pid: number; tag: string; srcPid: number; package: string; ts: string; lines: LogLine[]; last: number }

/**
 * Crash and ANR blocks out of the line stream. A block is the E lines of one process under one tag (AndroidRuntime
 * for crashes, ActivityManager for ANRs); it ends at a non-error line of that tag from that process, at the next block,
 * at 300 lines, or after 500 ms with nothing more.
 */
export class CrashDetector {
  private open: Open[] = [];

  push(l: LogLine, now = Date.now()): Crash[] {
    const done: Crash[] = [];
    for (const o of [...this.open]) {
      // Other tags from the same process (its other threads, system_server's other services) don't end a block.
      if (l.pid !== o.srcPid || l.tag !== o.tag) continue;
      if (l.level === 'E' || l.level === 'F') {
        if (/^FATAL EXCEPTION/.test(l.msg) || (o.kind === 'anr' && /^ANR in /.test(l.msg))) { done.push(this.close(o)); continue; } // a new block starts
        o.lines.push(l);
        o.last = now;
        if (o.kind === 'crash' && !o.package) {
          const p = /^Process: ([\w.:]+), PID: (\d+)/.exec(l.msg);
          if (p) { o.package = p[1]; o.pid = Number(p[2]); }
        } else if (o.kind === 'anr') {
          const p = /^PID: (\d+)/.exec(l.msg);
          if (p) o.pid = Number(p[1]);
        }
        if (o.lines.length >= CRASH_MAX_LINES) done.push(this.close(o));
      } else done.push(this.close(o));
    }
    if (l.tag === 'AndroidRuntime' && (l.level === 'E' || l.level === 'F') && /^FATAL EXCEPTION/.test(l.msg)) {
      this.open.push({ kind: 'crash', pid: l.pid, tag: l.tag, srcPid: l.pid, package: '', ts: l.ts, lines: [l], last: now });
    } else if (l.tag === 'ActivityManager' && l.level === 'E' && /^ANR in /.test(l.msg)) {
      const pkg = /^ANR in ([\w.:]+)/.exec(l.msg)?.[1] ?? '';
      this.open.push({ kind: 'anr', pid: l.pid, tag: l.tag, srcPid: l.pid, package: pkg, ts: l.ts, lines: [l], last: now });
    }
    return done;
  }

  /** Blocks with nothing new for 500 ms (or all of them, at the end of the stream). */
  flush(now = Date.now(), all = false): Crash[] {
    const done: Crash[] = [];
    for (const o of [...this.open]) if (all || now - o.last >= CRASH_IDLE_MS) done.push(this.close(o));
    return done;
  }

  get pending(): boolean { return this.open.length > 0; }

  private close(o: Open): Crash {
    this.open = this.open.filter((x) => x !== o);
    const pkg = (o.package.split(':')[0] || 'unknown').slice(0, 80);
    return { id: crypto.randomUUID(), kind: o.kind, package: pkg, pid: o.pid, ts: o.ts, lines: o.lines };
  }
}

/** The Error inbox entry for a crash: the first exception line (or the ANR line and its reason). */
export function crashRecord(c: Crash): { source: 'android'; project: string; level: string; message: string; sample: string } {
  let message: string;
  if (c.kind === 'crash') {
    const ex = c.lines.slice(1).find((l) => !/^(Process: |FATAL EXCEPTION|PID: )/.test(l.msg) && l.msg.trim());
    message = ex?.msg ?? c.lines[0]?.msg ?? 'Crash';
  } else {
    const reason = c.lines.find((l) => /^Reason: /.test(l.msg))?.msg;
    message = `ANR in ${c.package}${reason ? ` (${reason})` : ''}`;
  }
  const sample = c.lines.map((l) => `${l.ts} ${l.pid} ${l.tid} ${l.level} ${l.tag}: ${l.msg}`).join('\n');
  return { source: 'android', project: c.package, level: 'error', message, sample };
}

/* ---------------- the shared streams ---------------- */

/** skipped: lines this viewer missed while its socket was full; overSince: when it last went over the cap. */
interface Viewer { ws: WebSocket; pkg: string | null; pidTimer?: ReturnType<typeof setInterval>; pidBusy?: boolean; skipped: number; overSince?: number }
interface Stream { serial: string; child: ChildProcess; viewers: Map<WebSocket, Viewer>; carry: string; pending: LogLine[]; dropped: number; backlog: LogLine[]; detector: CrashDetector; timer: ReturnType<typeof setInterval>; idle?: ReturnType<typeof setTimeout> }

/** Small messages (pids): dropped, not queued, while the socket is full. */
const send = (ws: WebSocket, msg: unknown) => { if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < LOGCAT_BUFFER_CAP) ws.send(JSON.stringify(msg)); };

export class LogcatHub {
  private streams = new Map<string, Stream>();
  /** Crashes already recorded (a restarted stream replays the last 300 lines). */
  private seen = new Set<string>();

  /** stallMs: a viewer whose socket stays full this long (a frozen tab, a half-open link) is cut off, so the last one leaving ends adb logcat. */
  constructor(private onCrash: (serial: string, c: Crash) => void = () => undefined, private pidsEveryMs = 2000, private stallMs = 60_000) {}

  attach(ws: WebSocket, serial: string): void {
    const s = this.streams.get(serial) ?? this.open(serial);
    if (!s) { try { ws.close(4500, 'logcat failed to start'); } catch { /* gone */ } return; }
    const v: Viewer = { ws, pkg: null, skipped: 0 };
    s.viewers.set(ws, v);
    // The recent lines, minus those still waiting for the next batch (that batch reaches this window too).
    const recent = s.backlog.slice(0, Math.max(0, s.backlog.length - s.pending.length));
    if (recent.length) this.deliver(v, JSON.stringify({ t: 'lines', lines: recent }), recent.length);
    const stream = s;
    ws.on('message', (raw) => {
      let m: { t?: unknown; package?: unknown };
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (m.t !== 'package') return;
      const pkg = typeof m.package === 'string' && PACKAGE_RE.test(m.package) && m.package.length <= 200 ? m.package : null;
      this.setPackage(stream, v, pkg);
    });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => this.detach(stream, v));
  }

  private setPackage(s: Stream, v: Viewer, pkg: string | null) {
    if (v.pidTimer) clearInterval(v.pidTimer);
    v.pidTimer = undefined;
    v.pkg = pkg;
    if (!pkg) return;
    const poll = async () => {
      if (v.pidBusy || v.pkg !== pkg) return;
      v.pidBusy = true;
      try {
        const r = await adb(['-s', s.serial, 'shell', 'pidof', pkg], { timeoutMs: 5000 }).catch(() => null);
        const pids = (r?.stdout ?? '').split(/\s+/).filter((x) => /^\d{1,9}$/.test(x)).map(Number);
        if (v.pkg === pkg) send(v.ws, { t: 'pids', package: pkg, pids });
      } finally { v.pidBusy = false; }
    };
    void poll();
    v.pidTimer = setInterval(() => void poll(), this.pidsEveryMs);
  }

  private detach(s: Stream, v: Viewer) {
    if (v.pidTimer) clearInterval(v.pidTimer);
    v.pkg = null;
    s.viewers.delete(v.ws);
    if (!s.viewers.size) this.close(s);
  }

  private open(serial: string): Stream | null {
    let child: ChildProcess;
    try { child = adbSpawn(['-s', serial, 'logcat', '-v', 'threadtime', '-T', String(BACKLOG)]); } catch { return null; }
    const s: Stream = { serial, child, viewers: new Map(), carry: '', pending: [], dropped: 0, backlog: [], detector: new CrashDetector(), timer: setInterval(() => this.flush(s), 200) };
    this.streams.set(serial, s);
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => {
      const parts = (s.carry + chunk).split('\n');
      s.carry = parts.pop() ?? '';
      if (s.carry.length > 64 * 1024) s.carry = s.carry.slice(0, 64 * 1024);
      for (const p of parts) this.line(s, p);
    });
    child.stderr?.resume();
    const ended = () => {
      if (this.streams.get(serial) !== s) return;
      if (s.carry) { this.line(s, s.carry); s.carry = ''; }
      for (const c of s.detector.flush(Date.now(), true)) this.crash(s, c);
      this.flush(s);
      for (const v of s.viewers.values()) { if (v.pidTimer) clearInterval(v.pidTimer); try { v.ws.close(4000, 'logcat ended (the phone disconnected?)'); } catch { /* gone */ } }
      this.close(s);
    };
    child.on('exit', ended);
    child.on('error', ended);
    return s;
  }

  private line(s: Stream, raw: string) {
    const l = parseLogcatLine(raw);
    if (!l) return;
    s.pending.push(l);
    if (s.pending.length > BATCH_MAX) { s.dropped += s.pending.length - BATCH_MAX; s.pending.splice(0, s.pending.length - BATCH_MAX); }
    s.backlog.push(l);
    if (s.backlog.length > BACKLOG) s.backlog.splice(0, s.backlog.length - BACKLOG);
    const now = Date.now();
    for (const c of [...s.detector.flush(now), ...s.detector.push(l, now)]) this.crash(s, c);
    if (s.detector.pending) {
      if (s.idle) clearTimeout(s.idle);
      s.idle = setTimeout(() => { for (const c of s.detector.flush()) this.crash(s, c); }, CRASH_IDLE_MS + 50);
    }
  }

  /**
   * One message to one viewer, unless its socket is full (bufferedAmount over the cap): then its lines are counted as
   * skipped and sent later as a 'dropped' notice, once it has drained. A viewer full for stallMs is terminated; its
   * 'close' detaches it. msg null: only the notice (and the stall check). False if the message was not sent.
   */
  private deliver(v: Viewer, msg: string | null, lines: number, now = Date.now()): boolean {
    if (v.ws.readyState !== WebSocket.OPEN) return false;
    if (v.ws.bufferedAmount >= LOGCAT_BUFFER_CAP) {
      v.skipped += lines;
      v.overSince ??= now;
      if (now - v.overSince >= this.stallMs) { try { v.ws.terminate(); } catch { /* gone */ } }
      return false;
    }
    v.overSince = undefined;
    if (v.skipped) { v.ws.send(JSON.stringify({ t: 'dropped', n: v.skipped })); v.skipped = 0; }
    if (msg !== null) v.ws.send(msg);
    return true;
  }

  private flush(s: Stream) {
    // Lines dropped stream-wide (more than one batch between ticks) count against every viewer.
    if (s.dropped) { for (const v of s.viewers.values()) v.skipped += s.dropped; s.dropped = 0; }
    const lines = s.pending;
    s.pending = [];
    const msg = lines.length ? JSON.stringify({ t: 'lines', lines }) : null;
    // Every tick, lines or not: a quiet phone still sends a drained viewer its notice and still cuts off a stalled one.
    for (const v of [...s.viewers.values()]) this.deliver(v, msg, lines.length);
  }

  private crash(s: Stream, c: Crash) {
    this.flush(s); // its lines first
    const msg = JSON.stringify({ t: 'crash', crash: c });
    // 0: its lines went out (or were counted as skipped) in the batches flushed just above; the inbox still has it.
    for (const v of [...s.viewers.values()]) this.deliver(v, msg, 0);
    const key = `${s.serial}|${c.pid}|${c.ts}|${c.kind}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    if (this.seen.size > 1000) this.seen.delete(this.seen.values().next().value!);
    try { this.onCrash(s.serial, c); } catch { /* the inbox never stops the stream */ }
  }

  private close(s: Stream) {
    if (this.streams.get(s.serial) === s) this.streams.delete(s.serial);
    clearInterval(s.timer);
    if (s.idle) clearTimeout(s.idle);
    if (s.child.exitCode === null && s.child.signalCode === null) s.child.kill('SIGTERM');
  }

  /** Viewers of a phone right now (tests, health). */
  viewers(serial: string): number { return this.streams.get(serial)?.viewers.size ?? 0; }
  running(serial: string): boolean { return this.streams.has(serial); }

  stopAll() { for (const s of [...this.streams.values()]) { for (const v of s.viewers.values()) if (v.pidTimer) clearInterval(v.pidTimer); this.close(s); } }
}
