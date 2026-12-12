import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STATE_DIR } from '../config.js';
import { BOX_ID } from './remote/boxes.js';

/**
 * Tokens used per project and per session, read from Claude Code's own transcripts (~/.claude/projects/**.jsonl):
 * every assistant reply records its usage. Subagents and workflow agents have their own transcripts under the
 * session's folder, and they count too. Files are append-only, so after the first scan only new bytes are read.
 * Sessions on other boxes are counted from the copies of their logs (remote/logs.ts, STATE_DIR/remote/<box>/projects;
 * their subagents' and workflow agents' logs are copied too, so they count as they do here), kept apart by box: a box's folder of the same path is another project, so a project's totals only ever add up the logs
 * of the box it is on.
 */

/** A folder of Claude logs, and the box it came from (none: this server's own). */
export interface UsageRoot { dir: string; host?: string }

/** This server's ~/.claude/projects, then each box's copy folder under `remoteBase` that exists. */
export function usageRoots(local = path.join(os.homedir(), '.claude', 'projects'), remoteBase = path.join(STATE_DIR, 'remote')): UsageRoot[] {
  const out: UsageRoot[] = [{ dir: local }];
  let ids: string[];
  try { ids = fs.readdirSync(remoteBase).sort(); } catch { return out; }
  for (const id of ids) {
    if (!BOX_ID.test(id) || id === 'local') continue;
    const dir = path.join(remoteBase, id, 'projects');
    try { if (!fs.lstatSync(path.join(remoteBase, id)).isDirectory() || !fs.lstatSync(dir).isDirectory()) continue; } catch { continue; }
    out.push({ dir, host: id });
  }
  return out;
}

export interface TokenTotals { input: number; cacheWrite: number; cacheRead: number; output: number; total: number; messages: number }
const zero = (): TokenTotals => ({ input: 0, cacheWrite: 0, cacheRead: 0, output: 0, total: 0, messages: 0 });
const add = (a: TokenTotals, b: TokenTotals) => { a.input += b.input; a.cacheWrite += b.cacheWrite; a.cacheRead += b.cacheRead; a.output += b.output; a.total += b.total; a.messages += b.messages; };

interface FileState {
  size: number; offset: number; cwd: string; sessionId: string;
  /** The box the log came from (undefined: this server). */
  host?: string;
  totals: TokenTotals;
  hours: Map<number, number>; // hour start (ms) → total tokens, for "last 24 hours"
  slots: Map<number, SlotUsage>; // 5-minute slot start → tokens by kind (last 8 days), for "since the limit was hit"
  firstAt: number; lastAt: number;
  recentIds: string[]; // one reply is written as several lines with the same usage: count each message id once
  partial: string;
}

/** Tokens by kind. Cache re-reads are most of Claude Code's traffic but cost about a tenth of new input (API prices). */
export interface SlotUsage { input: number; cacheWrite: number; cacheRead: number; output: number }
export interface UsageSince extends SlotUsage { total: number; fresh: number }

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Usage of one transcript line, or null (not an assistant reply / no usage / already counted). */
export function lineUsage(line: string, seen: string[]): { t: TokenTotals; id: string; ts: number; cwd?: string; sessionId?: string } | null {
  if (!line.includes('"usage"')) {
    return null;
  }
  let d: Record<string, unknown>;
  try { d = JSON.parse(line) as Record<string, unknown>; } catch { return null; }
  const msg = d.message as Record<string, unknown> | undefined;
  const u = msg?.usage as Record<string, unknown> | undefined;
  if (d.type !== 'assistant' || !u) return null;
  const id = typeof msg?.id === 'string' ? msg.id : '';
  if (id && seen.includes(id)) return null;
  const t: TokenTotals = { input: num(u.input_tokens), cacheWrite: num(u.cache_creation_input_tokens), cacheRead: num(u.cache_read_input_tokens), output: num(u.output_tokens), total: 0, messages: 1 };
  t.total = t.input + t.cacheWrite + t.cacheRead + t.output;
  const ts = Date.parse(String(d.timestamp ?? '')) || 0;
  return { t, id, ts, cwd: typeof d.cwd === 'string' ? d.cwd : undefined, sessionId: typeof d.sessionId === 'string' ? d.sessionId : undefined };
}

export class TokenUsage {
  private files = new Map<string, FileState>();
  private scanning: Promise<void> | null = null;
  private lastScan = 0;

  private roots: () => UsageRoot[];

  /** One folder (this server's only, as the tests use it), or the folders to read, asked afresh on every scan. */
  constructor(root: string | (() => UsageRoot[]) = () => usageRoots()) {
    this.roots = typeof root === 'string' ? () => [{ dir: root }] : root;
  }

  private listFiles(): Array<{ file: string; host?: string }> {
    const out: Array<{ file: string; host?: string }> = [];
    const walk = (dir: string, depth: number, host: string | undefined) => {
      if (depth > 6) return;
      let es: fs.Dirent[];
      try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of es) {
        const p = path.join(dir, e.name);
        if (e.isDirectory() && !e.isSymbolicLink()) walk(p, depth + 1, host);
        else if (e.isFile() && e.name.endsWith('.jsonl')) out.push({ file: p, host });
      }
    };
    for (const r of this.roots()) walk(r.dir, 0, r.host);
    return out;
  }

  /** Read whatever was appended to each transcript since last time (at most every 10 s). */
  async refresh(force = false): Promise<void> {
    if (this.scanning) return this.scanning;
    if (!force && Date.now() - this.lastScan < 10_000) return;
    this.scanning = (async () => {
      await Promise.resolve(); // so `finally` never runs before `this.scanning` is set (an empty folder has nothing else to await)
      try {
        for (const { file, host } of this.listFiles()) {
          let st: fs.Stats;
          try { st = fs.statSync(file); } catch { continue; }
          let f = this.files.get(file);
          if (f && st.size < f.offset) f = undefined; // replaced/truncated: start over
          if (!f) {
            f = { size: 0, offset: 0, cwd: '', sessionId: path.basename(file, '.jsonl'), host, totals: zero(), hours: new Map(), slots: new Map(), firstAt: 0, lastAt: 0, recentIds: [], partial: '' };
            this.files.set(file, f);
          }
          if (st.size === f.offset) continue;
          await this.readFrom(file, f, st.size);
          // Let the server breathe between big files.
          await new Promise((r) => setImmediate(r));
        }
        for (const k of [...this.files.keys()]) if (!fs.existsSync(k)) this.files.delete(k);
      } finally { this.lastScan = Date.now(); this.scanning = null; }
    })();
    return this.scanning;
  }

  private async readFrom(file: string, f: FileState, size: number) {
    const CHUNK = 4 * 1024 * 1024;
    const fd = await fs.promises.open(file, 'r');
    try {
      while (f.offset < size) {
        const len = Math.min(CHUNK, size - f.offset);
        const buf = Buffer.alloc(len);
        const { bytesRead } = await fd.read(buf, 0, len, f.offset);
        if (!bytesRead) break;
        f.offset += bytesRead;
        const text = f.partial + buf.subarray(0, bytesRead).toString('utf8');
        const lines = text.split('\n');
        f.partial = lines.pop() ?? '';
        for (const line of lines) this.feed(f, line);
      }
      f.size = size;
    } finally { await fd.close(); }
  }

  private feed(f: FileState, line: string) {
    if (!f.cwd) { const m = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(line); if (m) { try { f.cwd = JSON.parse(`"${m[1]}"`) as string; } catch { /* odd escape */ } } }
    const r = lineUsage(line, f.recentIds);
    if (!r) return;
    if (r.cwd && !f.cwd) f.cwd = r.cwd;
    if (r.sessionId) f.sessionId = r.sessionId;
    if (r.id) { f.recentIds.push(r.id); if (f.recentIds.length > 64) f.recentIds.shift(); }
    add(f.totals, r.t);
    if (r.ts) {
      const h = Math.floor(r.ts / 3_600_000) * 3_600_000;
      f.hours.set(h, (f.hours.get(h) ?? 0) + r.t.total);
      if (r.ts > Date.now() - 8 * 86_400_000) {
        const m5 = Math.floor(r.ts / 300_000) * 300_000;
        const s = f.slots.get(m5) ?? { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
        s.input += r.t.input; s.cacheWrite += r.t.cacheWrite; s.cacheRead += r.t.cacheRead; s.output += r.t.output;
        f.slots.set(m5, s);
      }
      if (!f.firstAt || r.ts < f.firstAt) f.firstAt = r.ts;
      if (r.ts > f.lastAt) f.lastAt = r.ts;
    }
  }

  /**
   * Tokens used on this machine since `ts` (every project; 5-minute resolution), by kind. `fresh` = new input + cache
   * writes + output: what drives the cost; cache re-reads are counted separately (`total` includes them). This server's
   * own logs only, as before: a box may be signed in to another Claude account, whose credits these aren't.
   */
  async usageSince(ts: number): Promise<UsageSince> {
    await this.refresh();
    const from = Math.floor(ts / 300_000) * 300_000;
    const u = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
    for (const f of this.files.values()) {
      if (f.host) continue;
      for (const [slot, v] of f.slots) {
        if (slot < from) continue;
        u.input += v.input; u.cacheWrite += v.cacheWrite; u.cacheRead += v.cacheRead; u.output += v.output;
      }
    }
    const fresh = u.input + u.cacheWrite + u.output;
    return { ...u, fresh, total: fresh + u.cacheRead };
  }

  /**
   * New tokens (input + cache writes + output, as the credits pill counts them; cache re-reads left out) used since `ts`, per
   * session, from this server's own logs (5-minute resolution, so the slot `ts` falls in counts whole). A subagent's or workflow agent's own
   * transcript carries its parent's session id on its lines, so its tokens count for the parent (checked on real transcripts;
   * a file with no usage line yet is named by its file name until one arrives). Sessions with nothing are left out.
   */
  async newTokensBySessionSince(ts: number): Promise<Map<string, number>> {
    await this.refresh();
    const from = Math.floor(ts / 300_000) * 300_000;
    const out = new Map<string, number>();
    for (const f of this.files.values()) {
      if (f.host) continue;
      let n = 0;
      for (const [slot, v] of f.slots) if (slot >= from) n += v.input + v.cacheWrite + v.output;
      if (n > 0) out.set(f.sessionId, (out.get(f.sessionId) ?? 0) + n);
    }
    return out;
  }

  /**
   * One session's 5-minute slots (last 8 days; its helper agents' slots count for it, as in newTokensBySessionSince), copied, from
   * this server's own logs. Only the files already scanned are read: nothing is opened for the caller.
   */
  async slotsOfSession(sessionId: string): Promise<Map<number, SlotUsage>> {
    await this.refresh();
    const out = new Map<number, SlotUsage>();
    for (const f of this.files.values()) {
      if (f.host || f.sessionId !== sessionId) continue;
      for (const [slot, v] of f.slots) {
        const o = out.get(slot) ?? { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
        o.input += v.input; o.cacheWrite += v.cacheWrite; o.cacheRead += v.cacheRead; o.output += v.output;
        out.set(slot, o);
      }
    }
    return out;
  }

  /**
   * New tokens (input + cache writes + output; cache re-reads left out) used in the last 7 days by everything that ran inside each
   * of `projectDirs`, in one pass over the files already scanned (a file counts for the longest project folder that holds its
   * working folder; a file with no working folder yet, or on another box, counts for none). 5-minute resolution. Reads no
   * transcript itself: it only sums what `refresh` has kept. A project with nothing is 0.
   */
  async weekByProject(projectDirs: string[], now = Date.now()): Promise<Map<string, number>> {
    await this.refresh();
    const from = Math.floor((now - 7 * 86_400_000) / 300_000) * 300_000;
    const dirs = [...new Set(projectDirs)].sort((a, b) => b.length - a.length);
    const out = new Map<string, number>(dirs.map((d) => [d, 0]));
    for (const f of this.files.values()) {
      if (f.host || !f.cwd) continue;
      const dir = dirs.find((d) => f.cwd === d || f.cwd.startsWith(d + '/'));
      if (!dir) continue;
      let n = 0;
      for (const [slot, v] of f.slots) if (slot >= from) n += v.input + v.cacheWrite + v.output;
      out.set(dir, (out.get(dir) ?? 0) + n);
    }
    return out;
  }

  /** New tokens in the last 7 days for one project folder (see weekByProject). */
  async weekSince(projectDir: string, now = Date.now()): Promise<number> { return (await this.weekByProject([projectDir], now)).get(projectDir) ?? 0; }

  /** All tokens (cache re-reads included) since `ts`. */
  async totalSince(ts: number): Promise<number> { return (await this.usageSince(ts)).total; }

  /**
   * Totals for everything that ran inside `projectDir` (sessions, their subagents and workflow agents), on this server or,
   * with `host`, on that box (from the copies of its sessions' logs).
   */
  async forProject(projectDir: string, sessionId?: string, now = Date.now(), host?: string) {
    await this.refresh();
    const inside = (cwd: string) => cwd === projectDir || cwd.startsWith(projectDir + '/');
    const project = zero(), session = zero();
    let last24h = 0, firstAt = 0;
    const sessions = new Set<string>();
    for (const f of this.files.values()) {
      if (!f.cwd || !inside(f.cwd) || f.host !== host) continue;
      add(project, f.totals);
      sessions.add(f.sessionId);
      if (f.firstAt && (!firstAt || f.firstAt < firstAt)) firstAt = f.firstAt;
      for (const [h, n] of f.hours) if (h >= now - 24 * 3_600_000) last24h += n;
      if (sessionId && f.sessionId === sessionId) add(session, f.totals);
    }
    return { project, last24h, sessions: sessions.size, firstAt, session: sessionId ? session : undefined, computedAt: now };
  }
}

export const tokenUsage = new TokenUsage();
