import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../ctx.js';
import { STATE_DIR, TRANSCRIPTS_DIR } from '../config.js';
import type { SessionView } from '../lib/state.js';
import { projectOf, type ProjectRoots } from '../lib/normalize.js';
import { TranscriptAccumulator, usageSummary, type TranscriptMessage } from '../lib/transcript.js';
import { contextGauge } from './contextGauge.js';
import { scanRootsOf } from './projects.js';
import { boxOfView } from './remote/sessionBox.js';
import { BOX_ID } from './remote/boxes.js';
import { isTestFolder } from '../lib/testRuns.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: string) => UUID.test(s);

/**
 * What the log lookups need of a Ctx. remoteLogsDir moves the folder holding the copies of the boxes' logs (tests; it
 * isn't a Ctx field yet, so a test sets it on its ctx object).
 */
export type TranscriptCtx = Pick<Ctx, 'transcriptsDir'> & { remoteLogsDir?: string };

/** This server's own ~/.claude/projects (ctx.transcriptsDir overrides it in tests). */
export function transcriptsDirOf(ctx: Pick<Ctx, 'transcriptsDir'>): string {
  return ctx.transcriptsDir ?? TRANSCRIPTS_DIR;
}

/** Where the copies of the boxes' logs live (remote/logs.ts): <base>/<box id>/projects/<folder>/<session>.jsonl. */
export function remoteLogsDirOf(ctx: TranscriptCtx): string {
  return ctx.remoteLogsDir ?? path.join(STATE_DIR, 'remote');
}

/** One box's copy folder (the box's ~/.claude/projects as copied so far), or null for an id that isn't a box id. */
export function boxTranscriptsDir(ctx: TranscriptCtx, box: string): string | null {
  return BOX_ID.test(box) && box !== 'local' ? path.join(remoteLogsDirOf(ctx), box, 'projects') : null;
}

/** A real folder (not a link to one). */
function plainDir(p: string): boolean {
  try { const st = fs.lstatSync(p); return st.isDirectory() && !st.isSymbolicLink(); } catch { return false; }
}

/** Every box with a copy folder: [box id, folder], by id. */
function boxDirs(ctx: TranscriptCtx): Array<[string, string]> {
  let ids: string[];
  try { ids = fs.readdirSync(remoteLogsDirOf(ctx)).sort(); } catch { return []; }
  const out: Array<[string, string]> = [];
  for (const id of ids) {
    const d = boxTranscriptsDir(ctx, id);
    if (d && plainDir(path.dirname(d)) && plainDir(d)) out.push([id, d]);
  }
  return out;
}

/**
 * Every folder Claude logs are read from: this server's own first, then each box's copy that exists. With no box ever
 * used, that is this server's folder alone, as before.
 */
export function transcriptDirsOf(ctx: TranscriptCtx): string[] {
  return [transcriptsDirOf(ctx), ...boxDirs(ctx).map(([, d]) => d)];
}

/**
 * The box whose copy folder holds this log file, or undefined for one of this server's own. Paths written inside a box's
 * log (files Claude read or sent, images) are paths on that box, never to be opened here.
 */
export function boxOfTranscript(ctx: TranscriptCtx, file: string): string | undefined {
  const base = path.resolve(remoteLogsDirOf(ctx));
  const f = path.resolve(file);
  if (!f.startsWith(base + path.sep)) return undefined;
  const id = f.slice(base.length + 1).split(path.sep)[0];
  return BOX_ID.test(id) ? id : undefined;
}

/**
 * <dir>/*\/<sessionId>.jsonl, or null. Takes one folder, or several searched in order (transcriptDirsOf). Caller must
 * have validated the id.
 */
export function findTranscript(dirs: string | readonly string[], sessionId: string): string | null {
  if (!isUuid(sessionId)) return null;
  for (const dir of typeof dirs === 'string' ? [dirs] : dirs) {
    let subs: string[];
    try { subs = fs.readdirSync(dir); } catch { continue; }
    for (const d of subs) {
      const f = path.join(dir, d, `${sessionId}.jsonl`);
      try { if (fs.statSync(f).isFile()) return f; } catch { /* next */ }
    }
  }
  return null;
}

/**
 * One session's log. A session CodeWorks knows is looked up only where it runs: a box session in its box's copy, a
 * this server session in this server's own folder (so a copy from a box can never stand in for a this server session's log).
 * A session it doesn't know (History of a past session) is looked up everywhere, this server first.
 */
export function transcriptFor(ctx: TranscriptCtx & { sessions?: { get(id: string): SessionView | undefined } }, sessionId: string): string | null {
  if (!isUuid(sessionId)) return null;
  const v = ctx.sessions?.get(sessionId);
  if (!v) return findTranscript(transcriptDirsOf(ctx), sessionId);
  const box = boxOfView(v);
  if (!box) return findTranscript(transcriptsDirOf(ctx), sessionId);
  const d = boxTranscriptsDir(ctx, box);
  return d ? findTranscript(d, sessionId) : null;
}

// ---------------------------------------------------------------- history index

export interface HistoryEntry {
  id: string; cwd: string; project: string; title: string;
  startedAt: number; lastActivity: number; messageCount: number; sizeBytes: number;
  /** A session of CodeWorks' own automatic tests (its folder is the test project, lib/testRuns.ts); absent otherwise. */
  test?: boolean;
  /** The owner hid this session or its folder (set only when the list is asked for hidden rows too, `showHidden`). */
  hidden?: boolean;
}
interface Indexed { mtimeMs: number; size: number; entry: Omit<HistoryEntry, 'project'>; text: string; lower: string }

/** `hideTests`: leave out the sessions of CodeWorks' own automatic tests (Home, unless "Show test sessions" is ticked). */
export interface ListOptions {
  project?: string; q?: string; limit?: number; hideTests?: boolean;
  /** Lift the 500-row cap on `limit` (Continue last looks at every project in one pass; services/lastUsed.ts). */
  uncapped?: boolean;
  /** Whether a session (its id and folder) is hidden by the owner; those rows are dropped unless `showHidden`, which marks them instead. */
  isHidden?: (id: string, cwd: string) => boolean;
  showHidden?: boolean;
}
/** `testsHidden`: with hideTests, how many test sessions matched and were left out. `hiddenCount`: how many rows were left out as hidden (and `hiddenIds`, up to 500 of their ids, so Home counts a live session that is also a row once). */
export interface ListResult { sessions: Array<HistoryEntry & { snippet?: string }>; total: number; projects: string[]; testsHidden?: number; hiddenCount?: number; hiddenIds?: string[] }

function snippetAround(text: string, at: number, len: number): string {
  const from = Math.max(0, at - 60);
  const to = Math.min(text.length, at + len + 100);
  return (from > 0 ? '…' : '') + text.slice(from, to).replace(/\s+/g, ' ').trim() + (to < text.length ? '…' : '');
}

/** For one session's detail: where its log is, and, for a box's copy, that box's id and project folders. */
export interface DetailLookup {
  find(id: string): string | null;
  boxOf(file: string): { id: string; roots: string[] } | undefined;
}

/**
 * One entry per top-level transcript, re-parsed only when mtime or size changes. The list (History, past sessions on
 * Home) covers this server's own folder only: the copies of the boxes' logs hold just the sessions CodeWorks ran there, and
 * History of a box's older sessions is the second pass (2b). One session's detail (the
 * Conversation window reads it) also finds a box session's copy, through `lookup`.
 */
export class TranscriptIndex {
  private files = new Map<string, Indexed>();
  private running: Promise<void> | null = null;
  private lastScan = 0;

  constructor(private dir: string, private roots: () => ProjectRoots, private lookup?: DetailLookup) {}

  /** Cheap when nothing changed (one stat per file); throttled to one scan per `minGapMs`. */
  refresh(minGapMs = 2000): Promise<void> {
    if (this.running) return this.running;
    if (Date.now() - this.lastScan < minGapMs) return Promise.resolve();
    this.running = this.scan().finally(() => { this.running = null; this.lastScan = Date.now(); });
    return this.running;
  }

  private async scan(): Promise<void> {
    const seen = new Set<string>();
    let subs: string[];
    try { subs = await fs.promises.readdir(this.dir); } catch { this.files.clear(); return; }
    for (const d of subs) {
      let names: string[];
      try { names = await fs.promises.readdir(path.join(this.dir, d)); } catch { continue; }
      for (const n of names) {
        if (!n.endsWith('.jsonl')) continue;
        const file = path.join(this.dir, d, n);
        let st: fs.Stats;
        try { st = await fs.promises.stat(file); } catch { continue; }
        if (!st.isFile()) continue;
        seen.add(file);
        const prev = this.files.get(file);
        if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) continue;
        const id = n.slice(0, -'.jsonl'.length);
        const idx = await this.parseFile(file, id, st).catch(() => null);
        if (idx) this.files.set(file, idx); else this.files.delete(file);
        await new Promise((r) => setImmediate(r)); // let requests through between big files
      }
    }
    for (const f of this.files.keys()) if (!seen.has(f)) this.files.delete(f);
  }

  private async parseFile(file: string, id: string, st: fs.Stats): Promise<Indexed | null> {
    const raw = await fs.promises.readFile(file, 'utf8');
    const acc = new TranscriptAccumulator({ keepMessages: true }).feedAll(raw);
    if (acc.messageCount === 0) return null;
    const parts: string[] = [acc.title];
    for (const m of acc.messages) if (m.text) parts.push(m.text);
    const text = parts.join('\n');
    return {
      mtimeMs: st.mtimeMs, size: st.size, text, lower: text.toLowerCase(),
      entry: {
        id: UUID.test(acc.sessionId) ? acc.sessionId : id, cwd: acc.cwd, title: acc.title || '(untitled)',
        startedAt: acc.firstTs || st.birthtimeMs, lastActivity: Math.max(acc.lastTs, 0) || st.mtimeMs,
        messageCount: acc.messageCount, sizeBytes: st.size,
      },
    };
  }

  async list(opts: ListOptions = {}): Promise<ListResult> {
    await this.refresh();
    const roots = this.roots();
    const q = (opts.q ?? '').trim().toLowerCase();
    const limit = Math.max(1, opts.uncapped ? (opts.limit ?? Infinity) : Math.min(500, opts.limit ?? 100));
    const projects = new Set<string>();
    const out: ListResult['sessions'] = [];
    const byId = new Map<string, { idx: Indexed; project: string }>();
    for (const idx of this.files.values()) {
      const project = projectOf(idx.entry.cwd, roots);
      if (project) projects.add(project);
      const prev = byId.get(idx.entry.id);
      if (!prev || prev.idx.entry.lastActivity < idx.entry.lastActivity) byId.set(idx.entry.id, { idx, project });
    }
    let testsHidden = 0, hiddenCount = 0;
    const hiddenIds: string[] = [];
    for (const { idx, project } of byId.values()) {
      if (opts.project && project !== opts.project) continue;
      let snippet: string | undefined;
      if (q) {
        const at = idx.lower.indexOf(q);
        if (at < 0) continue;
        snippet = snippetAround(idx.text, at, q.length);
      }
      // Left out before the limit, so a test run's hundred sessions never push the owner's own off the list.
      const test = isTestFolder(idx.entry.cwd);
      if (test && opts.hideTests) { testsHidden++; continue; }
      // Hidden rows go before the limit too, so they never push the visible ones off the list.
      const hid = !!opts.isHidden?.(idx.entry.id, idx.entry.cwd);
      if (hid && !opts.showHidden) { hiddenCount++; if (hiddenIds.length < 500) hiddenIds.push(idx.entry.id); continue; }
      out.push({ ...idx.entry, project, ...(test ? { test: true } : {}), ...(hid ? { hidden: true } : {}), ...(snippet ? { snippet } : {}) });
    }
    out.sort((a, b) => b.lastActivity - a.lastActivity);
    return { sessions: out.slice(0, limit), total: out.length, projects: [...projects].sort(), ...(opts.hideTests ? { testsHidden } : {}), ...(opts.isHidden ? { hiddenCount, hiddenIds } : {}) };
  }

  /** Full detail for one session. Messages are capped to the newest `cap`, oldest first. */
  async detail(id: string, cap = 2000, opts: { notices?: boolean } = {}): Promise<{ session: HistoryEntry; messages: TranscriptMessage[]; total: number; model: string; contextTokens: number; costUSD?: number; compactions: number } | null> {
    if (!isUuid(id)) return null;
    const file = this.lookup ? this.lookup.find(id) : findTranscript(this.dir, id);
    if (!file) return null;
    const raw = await fs.promises.readFile(file, 'utf8');
    const st = await fs.promises.stat(file);
    const acc = new TranscriptAccumulator({ keepMessages: true, notices: opts.notices === true }).feedAll(raw);
    // A box's log is named the way its events are (remote/ingest.ts): '<box id>:<name>' from the box's own project folders,
    // never matched against this server's (the same path here is another project, or none).
    const box = this.lookup?.boxOf(file);
    const boxName = box && acc.cwd.startsWith('/') ? projectOf(acc.cwd, [...box.roots], '') : '';
    const project = box ? (boxName ? `${box.id}:${boxName}` : '') : projectOf(acc.cwd, this.roots());
    return {
      session: {
        id, cwd: acc.cwd, project, title: acc.title || '(untitled)',
        startedAt: acc.firstTs || st.birthtimeMs, lastActivity: acc.lastTs || st.mtimeMs, messageCount: acc.messageCount, sizeBytes: st.size,
      },
      messages: acc.messages.slice(-cap), total: acc.messages.length, model: acc.model,
      contextTokens: acc.usage?.contextTokens ?? 0, costUSD: acc.cost?.totalCostUSD, compactions: acc.compactions.length,
    };
  }
}

const indexes = new WeakMap<object, TranscriptIndex>();
/** One shared index per Ctx (routes and tests use the same instance). */
export function historyIndex(ctx: Ctx): TranscriptIndex {
  let idx = indexes.get(ctx);
  if (!idx) {
    idx = new TranscriptIndex(transcriptsDirOf(ctx), () => scanRootsOf(ctx.settings.get()), {
      find: (id) => transcriptFor(ctx, id),
      boxOf: (file) => {
        const id = boxOfTranscript(ctx, file);
        if (!id) return undefined;
        return { id, roots: (ctx.settings.get().boxes ?? []).find((b) => b.id === id)?.projectRoots ?? [] };
      },
    });
    indexes.set(ctx, idx);
  }
  return idx;
}

// ---------------------------------------------------------------- tailer

const ACTIVE_MS = 30 * 60_000;
const MIN_INGEST_GAP_MS = 10_000;
const FIRST_READ_BYTES = 1024 * 1024;
const MAX_READ_BYTES = 8 * 1024 * 1024;

interface Tail { file: string; offset: number; carry: Buffer; acc: TranscriptAccumulator; lastIngest: number; lastSig: string; primed: boolean }

/** Follows the transcripts of recently active sessions and turns usage data into `usage` events. */
export class TranscriptTailer {
  private tails = new Map<string, Tail>();
  private pathCache = new Map<string, string>();
  private missingUntil = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  /** `dir` pins one folder (tests); otherwise each session's log is looked up where it runs (transcriptFor). */
  constructor(private ctx: Ctx, private dir?: string) {}

  start(intervalMs = 5000) {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick().catch(() => undefined), intervalMs);
    this.timer.unref();
    void this.tick().catch(() => undefined);
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  private locate(id: string, now: number): string | null {
    const hit = this.pathCache.get(id);
    if (hit) return hit;
    if ((this.missingUntil.get(id) ?? 0) > now) return null;
    const f = this.dir ? findTranscript(this.dir, id) : transcriptFor(this.ctx, id);
    if (f) this.pathCache.set(id, f); else this.missingUntil.set(id, now + 30_000);
    return f;
  }

  async tick(now = Date.now()): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    let ingested = 0;
    try {
      const active = this.ctx.sessions.list().filter((s) => s.lastEventAt > now - ACTIVE_MS && isUuid(s.id));
      const ids = new Set(active.map((s) => s.id));
      for (const id of this.tails.keys()) if (!ids.has(id)) this.tails.delete(id);
      for (const v of active) {
        const file = this.locate(v.id, now);
        if (!file) continue;
        let tail = this.tails.get(v.id);
        if (!tail) { tail = { file, offset: 0, carry: Buffer.alloc(0), acc: new TranscriptAccumulator(), lastIngest: 0, lastSig: '', primed: false }; this.tails.set(v.id, tail); }
        await this.readNew(tail);
        const u = tail.acc.usage;
        if (!u) continue;
        const sig = `${u.inputTokens}/${u.outputTokens}/${u.cacheRead}/${u.cacheCreate}/${tail.acc.model}`;
        // The context gauge follows every reply, mid-turn too (separate from the throttled usage events below).
        const gauge = contextGauge(this.ctx);
        gauge.noteSig(v.id, sig);
        // A reply from before the latest compaction isn't what is in the window now (preserved replies are rewritten
        // after the boundary with their old timestamps, so compare times, not line order).
        if (u.contextTokens && tail.acc.usageAt > (tail.acc.compactions.at(-1) ?? 0)) gauge.noteTokens(v.id, u.contextTokens, sig, tail.acc.model || undefined, now);
        if (sig === tail.lastSig || now - tail.lastIngest < MIN_INGEST_GAP_MS) continue;
        if (this.ctx.sessions.modReportsUsage(v.id, now)) { tail.lastSig = sig; continue; } // the mod's richer numbers win
        tail.lastSig = sig; tail.lastIngest = now;
        this.ctx.sessions.ingest({
          ts: now, session_id: v.id, project: v.project, agent: 'main', kind: 'usage', summary: usageSummary(u),
          payload: { inputTokens: u.inputTokens, outputTokens: u.outputTokens, cacheRead: u.cacheRead, cacheCreate: u.cacheCreate, contextTokens: u.contextTokens, model: tail.acc.model || undefined },
        });
        ingested++;
      }
    } finally { this.busy = false; }
    return ingested;
  }

  /** Read bytes appended since the last offset; the first read starts near the end of the file. */
  private async readNew(t: Tail): Promise<void> {
    let fh: fs.promises.FileHandle;
    try { fh = await fs.promises.open(t.file, 'r'); } catch { return; }
    try {
      const size = (await fh.stat()).size;
      let skipPartial = false;
      if (!t.primed) {
        t.primed = true;
        if (size > FIRST_READ_BYTES) { t.offset = size - FIRST_READ_BYTES; skipPartial = true; }
      } else if (size < t.offset) { // truncated or replaced
        t.offset = 0; t.carry = Buffer.alloc(0); t.acc = new TranscriptAccumulator();
      }
      while (t.offset < size) {
        const want = Math.min(size - t.offset, MAX_READ_BYTES);
        const buf = Buffer.alloc(want);
        const { bytesRead } = await fh.read(buf, 0, want, t.offset);
        if (bytesRead <= 0) break;
        t.offset += bytesRead;
        let data = Buffer.concat([t.carry, buf.subarray(0, bytesRead)]);
        if (skipPartial) {
          const nl = data.indexOf(0x0a);
          if (nl < 0) { t.carry = Buffer.alloc(0); continue; }
          data = data.subarray(nl + 1); skipPartial = false;
        }
        const last = data.lastIndexOf(0x0a);
        if (last < 0) { t.carry = data; continue; }
        t.carry = Buffer.from(data.subarray(last + 1));
        for (const line of data.subarray(0, last).toString('utf8').split('\n')) t.acc.feed(line);
      }
    } finally { await fh.close(); }
  }
}

export function startTranscriptTailer(ctx: Ctx): TranscriptTailer {
  const t = new TranscriptTailer(ctx);
  t.start();
  return t;
}
