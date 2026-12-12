import fs from 'node:fs';
import type { Ctx } from '../ctx.js';
import type { CwEvent } from '../lib/events.js';
import { transcriptFor } from './transcripts.js';

/**
 * Context gauge: how full each session's context window is, measured against the point Claude Code
 * auto-compacts at. Live numbers come from the transcript tailer (every few seconds, mid-turn too) and the
 * codeworks-bridge mod (each turn: the window, the auto-compact point and /context's breakdown).
 */

export type Zone = 'green' | 'yellow' | 'red' | 'unknown';
export interface ContextLive {
  id: string;
  /** Tokens in the window now; null right after a compaction until the next reply measures it. */
  tokens: number | null;
  window: number | null;
  /** Where auto-compaction runs; estimated from the window when the mod hasn't said. */
  threshold: number | null;
  thresholdExact: boolean;
  autoCompact: boolean;
  /** tokens / threshold, 0-100+ (null without both). */
  percent: number | null;
  zone: Zone;
  at: number;
  compactedAt: number | null;
}
export interface BreakdownRow { name: string; kind: string; tokens: number }

/** Claude Code keeps about this much free for the compaction itself (/context's "Autocompact buffer" on 1M Opus). */
const BUFFER = 33_000;
/** Green below 70% of the auto-compact point, yellow below 90%, red from there. */
export function zoneOf(percent: number | null): Zone {
  if (percent === null) return 'unknown';
  return percent >= 90 ? 'red' : percent >= 70 ? 'yellow' : 'green';
}
export function estimateThreshold(window: number): number {
  return window > BUFFER * 4 ? window - BUFFER : Math.round(window * 0.85);
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

interface Known { window: number; threshold: number | null; autoCompact: boolean; model: string }

export class ContextGauge {
  private live = new Map<string, ContextLive>();
  private known = new Map<string, Known>();
  private sigAtCompact = new Map<string, string>();
  private lastSent = new Map<string, number>();
  private pending = new Map<string, NodeJS.Timeout>();

  constructor(private ctx: Ctx) {
    ctx.snapshot.contextLive = {};
    ctx.bus.on('event', (e: CwEvent) => this.onEvent(e));
  }

  /** The window size learned per model from mod reports, so sessions without a mod report still get a gauge. */
  private modelWindows(): Record<string, { window: number; threshold: number | null }> {
    return this.ctx.kv.get<Record<string, { window: number; threshold: number | null }>>('contextWindows', {});
  }

  private knownFor(id: string, model?: string): Known | null {
    const k = this.known.get(id);
    if (k) return k;
    const missAt = this.misses.get(id);
    if (missAt && Date.now() - missAt < 60_000) { const m = model ? this.modelWindows()[model] : undefined; return m ? { window: m.window, threshold: m.threshold, autoCompact: true, model: model! } : null; }
    // After a restart: the session's last mod report, else what this model's window has been.
    const last = this.ctx.events.query({ session: id, kind: 'usage', limit: 50 }).reverse().find((e) => num((e.payload as Record<string, unknown>).contextWindow));
    if (last) {
      const p = last.payload as Record<string, unknown>;
      const got: Known = { window: num(p.contextWindow), threshold: num(p.compactThreshold) || null, autoCompact: p.autoCompact !== false, model: String(p.model ?? '') };
      this.known.set(id, got);
      return got;
    }
    this.misses.set(id, Date.now()); // no report on record: don't query again on every tailer tick
    const m = model ? this.modelWindows()[model] : undefined;
    return m ? { window: m.window, threshold: m.threshold, autoCompact: true, model: model! } : null;
  }

  private build(id: string, tokens: number | null, at: number, model?: string): ContextLive {
    const k = this.knownFor(id, model);
    const window = k?.window ?? null;
    const exact = !!k?.threshold;
    const threshold = k?.threshold ?? (window ? estimateThreshold(window) : null);
    const percent = tokens !== null && threshold ? Math.round((tokens / threshold) * 1000) / 10 : null;
    return {
      id, tokens, window, threshold, thresholdExact: exact, autoCompact: k?.autoCompact ?? true, percent,
      zone: k?.autoCompact === false ? (percent !== null && window && tokens !== null && tokens / window >= 0.9 ? 'red' : zoneOf(percent)) : zoneOf(percent),
      at, compactedAt: this.live.get(id)?.compactedAt ?? null,
    };
  }

  /** From the transcript tailer: the main thread's last reply's input side (`sig` changes with every new reply). */
  noteTokens(id: string, tokens: number, sig: string, model: string | undefined, at = Date.now()) {
    if (this.ended.has(id) || this.ctx.sessions.get(id)?.status === 'done') return;
    if (this.sigAtCompact.get(id) === sig) return; // the reply from before a compaction: not what is in the window now
    const prev = this.live.get(id);
    if (prev && prev.tokens === tokens && prev.window !== null) return;
    const next = this.build(id, tokens, at, model);
    if (prev && prev.tokens === next.tokens && prev.window === next.window && prev.threshold === next.threshold && prev.zone === next.zone && prev.autoCompact === next.autoCompact) return;
    this.set(next);
  }
  /** Sessions that ended: the tailer may still read their transcript for a while, but the gauge is gone. */
  private ended = new Set<string>();
  private misses = new Map<string, number>();

  /** From the mod's per-turn report (POST /api/mod/usage). */
  noteMod(id: string, b: Record<string, unknown>, at = Date.now()) {
    const window = num(b.contextWindow);
    if (window) {
      const prev = this.known.get(id);
      // An older mod (before it sent the auto-compact point) leaves out the threshold: keep the one already known.
      const threshold = num(b.compactThreshold) || (prev?.window === window ? prev.threshold : null) || (this.modelWindows()[String(b.model ?? '')]?.window === window ? this.modelWindows()[String(b.model ?? '')].threshold : null);
      const k: Known = { window, threshold, autoCompact: b.autoCompact !== false, model: String(b.model ?? '') };
      this.known.set(id, k);
      if (k.model) {
        const all = this.modelWindows();
        const cur = all[k.model];
        if (!cur || cur.window !== k.window || cur.threshold !== k.threshold) this.ctx.kv.set('contextWindows', { ...all, [k.model]: { window: k.window, threshold: k.threshold } });
      }
    }
    if (Array.isArray(b.breakdown)) {
      const rows: BreakdownRow[] = (b.breakdown as Array<Record<string, unknown>>).slice(0, 24).map((r) => ({
        name: String(r.name ?? '').replace(/[^\w ()./:&+-]/g, '').slice(0, 40), kind: String(r.kind ?? '').replace(/[^a-z]/g, '').slice(0, 16), tokens: num(r.tokens),
      }));
      const all = this.ctx.kv.get<Record<string, { at: number; rows: BreakdownRow[] }>>('contextBreakdowns', {});
      all[id] = { at, rows };
      const keep = Object.entries(all).sort((x, y) => y[1].at - x[1].at).slice(0, 40); // only recent sessions
      this.ctx.kv.set('contextBreakdowns', Object.fromEntries(keep));
    }
    if (this.ended.has(id)) return;
    const tokens = num(b.contextTokens);
    if (tokens) this.sigAtCompact.delete(id);
    this.set(this.build(id, tokens || this.live.get(id)?.tokens || null, at, String(b.model ?? '') || undefined));
  }

  private onEvent(e: CwEvent) {
    if (e.kind === 'post_compact') {
      const prev = this.live.get(e.session_id);
      this.sigAtCompact.set(e.session_id, this.lastSig.get(e.session_id) ?? '');
      const next = this.build(e.session_id, null, e.ts);
      next.compactedAt = e.ts;
      if (prev || next.window) this.set(next, true);
    } else if (e.kind === 'session_end') {
      const id = e.session_id;
      this.ended.add(id);
      const t = this.pending.get(id);
      if (t) { clearTimeout(t); this.pending.delete(id); }
      for (const m of [this.live, this.known, this.lastSig, this.sigAtCompact, this.lastSent, this.sentZone, this.misses]) m.delete(id);
      this.publish(id, null);
    } else if (e.kind === 'session_start') {
      this.ended.delete(e.session_id); // resumed
    }
  }
  private lastSig = new Map<string, string>();
  /** The tailer's signature of the reply it last saw, kept so a compaction can ignore that reply. */
  noteSig(id: string, sig: string) { this.lastSig.set(id, sig); }

  /** After a restart: each running session's last reading (none if it compacted since). */
  seed() {
    for (const v of this.ctx.sessions.list()) {
      if (v.status === 'done' || this.live.has(v.id)) continue;
      const u = this.ctx.events.query({ session: v.id, kind: 'usage', limit: 1 })[0];
      const tokens = u ? num((u.payload as Record<string, unknown>).contextTokens) : 0;
      if (!tokens) continue;
      const c = this.ctx.events.query({ session: v.id, kind: 'post_compact', limit: 1 })[0];
      const live = this.build(v.id, c && c.ts > u.ts ? null : tokens, u.ts, String((u.payload as Record<string, unknown>).model ?? '') || undefined);
      if (c) live.compactedAt = c.ts;
      this.live.set(v.id, live);
      (this.ctx.snapshot.contextLive as Record<string, ContextLive>)[v.id] = live;
    }
  }

  get(id: string): ContextLive | null { return this.live.get(id) ?? null; }
  breakdown(id: string): { at: number; rows: BreakdownRow[] } | null { return this.ctx.kv.get<Record<string, { at: number; rows: BreakdownRow[] }>>('contextBreakdowns', {})[id] ?? null; }

  private set(v: ContextLive, now = false) {
    this.live.set(v.id, v);
    (this.ctx.snapshot.contextLive as Record<string, ContextLive>)[v.id] = v;
    // At most one broadcast every 3 s per session (a change of zone goes out at once).
    const last = this.lastSent.get(v.id) ?? 0;
    const prevZone = this.sentZone.get(v.id);
    const wait = now || prevZone !== v.zone ? 0 : Math.max(0, 3000 - (Date.now() - last));
    const pend = this.pending.get(v.id);
    if (pend) { if (wait) return; clearTimeout(pend); this.pending.delete(v.id); }
    const go = () => { this.pending.delete(v.id); this.publish(v.id, this.live.get(v.id) ?? null); };
    if (!wait) go(); else { const t = setTimeout(go, wait); t.unref(); this.pending.set(v.id, t); }
  }
  private sentZone = new Map<string, Zone>();
  private publish(id: string, v: ContextLive | null) {
    this.lastSent.set(id, Date.now());
    if (v) this.sentZone.set(id, v.zone); else { this.sentZone.delete(id); delete (this.ctx.snapshot.contextLive as Record<string, ContextLive>)[id]; }
    this.ctx.bus.broadcast({ t: 'context', id, context: v });
  }
}

const gauges = new WeakMap<object, ContextGauge>();
export function contextGauge(ctx: Ctx): ContextGauge {
  let g = gauges.get(ctx);
  if (!g) { g = new ContextGauge(ctx); gauges.set(ctx, g); }
  return g;
}

/* ---------------- history, turns left, breakdown (pure parts are exported for tests) ---------------- */

export interface Point { t: number; tokens: number }

/** Keep at most `max` points: the highest reading in each time bucket. */
export function downsample(points: Point[], max = 120): Point[] {
  if (points.length <= max) return points;
  const t0 = points[0].t, t1 = points[points.length - 1].t;
  const step = (t1 - t0) / max || 1;
  const out: Point[] = [];
  for (const p of points) {
    const b = Math.min(max - 1, Math.floor((p.t - t0) / step));
    const cur = out[out.length - 1];
    if (cur && Math.min(max - 1, Math.floor((cur.t - t0) / step)) === b) { if (p.tokens >= cur.tokens) out[out.length - 1] = p; }
    else out.push(p);
  }
  return out;
}

/**
 * Roughly how many more turns fit before auto-compaction: the median growth of recent turns (the fill at the end of
 * each of the owner's prompts, skipping turns that compacted) into the room left. Null until there are 2 turns to go on.
 */
export function turnsLeft(points: Point[], prompts: number[], compactions: number[], current: number | null, threshold: number | null): { turns: number | null; perTurn: number | null } {
  if (current === null || !threshold) return { turns: null, perTurn: null };
  const ends: Array<{ t: number; tokens: number }> = [];
  const starts = [...prompts].sort((a, b) => a - b);
  for (let i = 0; i < starts.length; i++) {
    const until = starts[i + 1] ?? Infinity;
    let last: Point | null = null;
    for (const p of points) if (p.t >= starts[i] && p.t < until) last = p;
    if (last) ends.push(last);
  }
  const growth: number[] = [];
  for (let i = 1; i < ends.length; i++) {
    const compacted = compactions.some((c) => c > ends[i - 1].t && c <= ends[i].t);
    const g = ends[i].tokens - ends[i - 1].tokens;
    if (!compacted && g > 0) growth.push(g);
  }
  const recent = growth.slice(-8).sort((a, b) => a - b);
  if (recent.length < 2) return { turns: null, perTurn: null };
  const perTurn = recent[Math.floor(recent.length / 2)];
  return { turns: Math.max(0, Math.floor((threshold - current) / perTurn)), perTurn };
}

/**
 * Tokens of file contents Claude has read since the last compaction (Read results in the transcript, about 4
 * characters a token). /context counts them inside "Messages"; this says how much of that is files.
 */
export function filesReadTokens(jsonl: string): number {
  const c = new FilesReadCounter();
  c.feed(jsonl + '\n');
  return c.tokens;
}

/** Running count of Read results per transcript: each call reads only the bytes added since the last one. */
export class FilesReadCounter {
  offset = 0; carry = ''; chars = 0; readIds = new Set<string>();
  feed(text: string) {
    const lines = (this.carry + text).split('\n');
    this.carry = lines.pop() ?? '';
    for (const line of lines) {
      if (!line) continue;
      let r: Record<string, unknown>;
      try { r = JSON.parse(line); } catch { continue; }
      if (r.isSidechain === true) continue;
      if (r.type === 'system' && r.subtype === 'compact_boundary') { this.chars = 0; this.readIds.clear(); continue; }
      const content = (r.message as { content?: unknown } | undefined)?.content;
      if (!Array.isArray(content)) continue;
      for (const c of content as Array<Record<string, unknown>>) {
        if (r.type === 'assistant' && c.type === 'tool_use' && c.name === 'Read' && typeof c.id === 'string') this.readIds.add(c.id);
        else if (r.type === 'user' && c.type === 'tool_result' && typeof c.tool_use_id === 'string' && this.readIds.has(c.tool_use_id)) {
          const v = c.content;
          if (typeof v === 'string') this.chars += v.length;
          else if (Array.isArray(v)) for (const x of v as Array<Record<string, unknown>>) if (typeof x.text === 'string') this.chars += x.text.length;
        }
      }
    }
  }
  get tokens() { return Math.round(this.chars / 4); }
}
const counters = new Map<string, FilesReadCounter>();
async function filesReadFor(ctx: Ctx, id: string): Promise<number | null> {
  const file = transcriptFor(ctx, id); // a box session's copy (remote/logs.ts) for a session on another box
  if (!file) return null;
  let fh: fs.promises.FileHandle | null = null;
  try {
    fh = await fs.promises.open(file, 'r');
    const size = (await fh.stat()).size;
    let c = counters.get(file);
    if (!c || size < c.offset) { c = new FilesReadCounter(); counters.set(file, c); }
    // Read the new part in 8 MB slices, yielding between them so a big first read doesn't stall the server.
    while (c.offset < size) {
      const len = Math.min(8 * 1024 * 1024, size - c.offset);
      const buf = Buffer.alloc(len);
      const { bytesRead } = await fh.read(buf, 0, len, c.offset);
      if (!bytesRead) break;
      c.offset += bytesRead;
      c.feed(buf.subarray(0, bytesRead).toString('utf8'));
      await new Promise((r) => setImmediate(r));
    }
    return c.tokens;
  } catch { return null; } finally { await fh?.close(); }
}

/** The owner's four groups out of /context's rows, plus free space and the compaction reserve. */
export function groupBreakdown(rows: BreakdownRow[], filesRead: number | null) {
  const g = { instructions: 0, tools: 0, files: 0, conversation: 0, free: 0, reserved: 0 };
  for (const r of rows) {
    const n = r.name.toLowerCase();
    if (r.kind === 'free' || n.includes('free space')) g.free += r.tokens;
    else if (r.kind === 'buffer' || n.includes('buffer')) g.reserved += r.tokens;
    else if (r.kind === 'deferred') continue; // loaded on demand: not in the window
    else if (n.includes('message')) g.conversation += r.tokens;
    else if (n.includes('system prompt') || n.includes('memory')) g.instructions += r.tokens;
    else g.tools += r.tokens; // system tools, MCP tools, custom agents, skills, slash commands
  }
  if (filesRead !== null) { g.files = Math.min(filesRead, g.conversation); g.conversation -= g.files; }
  return g;
}

/** Everything the gauge's detail view shows for one session (the files-read estimate only when the breakdown is open). */
export async function contextDetail(ctx: Ctx, id: string, withFiles = false) {
  const g = contextGauge(ctx);
  const live = g.get(id);
  const usage = ctx.events.query({ session: id, kind: 'usage', limit: 2000 });
  const points: Point[] = usage.map((e) => ({ t: e.ts, tokens: num((e.payload as Record<string, unknown>).contextTokens) })).filter((p) => p.tokens > 0);
  if (live?.tokens) points.push({ t: live.at, tokens: live.tokens });
  points.sort((a, b) => a.t - b.t);
  const compactions = ctx.events.query({ session: id, kind: 'post_compact', limit: 200 }).map((e) => ({ t: e.ts, trigger: String((e.payload as Record<string, unknown>).trigger ?? '') }));
  const prompts = ctx.events.query({ session: id, kind: 'prompt', limit: 2000 }).map((e) => e.ts);
  const left = turnsLeft(points, prompts, compactions.map((c) => c.t), live?.tokens ?? null, live?.threshold ?? null);
  const b = g.breakdown(id);
  return {
    live, history: downsample(points), compactions, turnsLeft: left.turns, perTurn: left.perTurn,
    breakdown: b ? { at: b.at, rows: b.rows, groups: groupBreakdown(b.rows, withFiles ? await filesReadFor(ctx, id) : null) } : null,
  };
}
