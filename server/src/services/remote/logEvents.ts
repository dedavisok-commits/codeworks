import crypto from 'node:crypto';
import path from 'node:path';
import type { NewCwEvent } from '../../lib/events.js';
import { normalizeHook, projectOf, type HookPayload, type ProjectRoots } from '../../lib/normalize.js';
import { isMetaPrompt } from '../../lib/transcript.js';

/**
 * Status without hooks (one-way for every box). A box has no
 * path back to this server, so its sessions' hooks can't report. Instead the new lines of each box session's Claude log
 * (the copy remote/logs.ts keeps) are turned into the events those hooks would have sent, built as the same hook payloads
 * and normalised by lib/normalize.ts, so lib/state.ts applies them exactly as it applies a hook's:
 * - the user's prompt (a user line the owner typed, or a background task's notice) → UserPromptSubmit;
 * - each tool call (a tool_use block of an assistant line) → PreToolUse, and its result (a tool_result block of a user
 *   line) → PostToolUse, or PostToolUseFailure when it is an error (a refused tool too);
 * - the end of Claude's turn (an assistant message whose stop_reason ends the turn) → Stop, with its text as
 *   last_assistant_message, once per message; an API error line → StopFailure;
 * - a compaction (the summary line a compaction writes) → PostCompact.
 * Only 'user' and 'assistant' lines are read: Claude Code also writes copies of its requests ('api-request-blob'),
 * attachments, titles, costs and system lines, all skipped. A subagent's lines (isSidechain) are skipped too: the main
 * log carries the Agent tool call and its result, which show what the subagent was for.
 *
 * Every event is stamped with the box (host), with the session id of the log being followed (a box is not trusted: a line
 * naming another session is skipped, so a box can't make CodeWorks show sessions it doesn't follow) and named after the
 * box's project ('<box id>:<name>'). A line is turned into
 * events at most once (its uuid is remembered), so a copy that starts again from the first byte (a log that got shorter
 * on the box, or moved to another folder) never repeats them. The first time a session's log is read from its start, the
 * lines from before CodeWorks began following it (a resumed session's history) only count as seen.
 */

/** What the converter needs of a box (Settings' Box has these and more). */
export interface LogEventsBox { id: string; projectRoots: string[] }

/** The stop reasons that don't end Claude's turn (a tool runs next, or the server paused it). */
const NOT_TURN_END = new Set(['tool_use', 'pause_turn']);
/** Most line keys remembered per session; the oldest are forgotten first. */
export const MAX_SEEN_LINES = 50_000;
/** Most tool calls waiting for their result per session. */
const MAX_OPEN_TOOLS = 1_000;
/** A line longer than this is skipped (Claude's lines are far shorter; this keeps a broken log from filling memory). */
export const MAX_LINE_BYTES = 64 * 1024 * 1024;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface PendingStop { msgId: string; texts: string[]; base: Json; ts: number }

interface SessionState {
  /** The bytes after the last newline: a line still being written. */
  partial: Buffer;
  /** True while the rest of an over-long line is being skipped (up to its newline). */
  skipping: boolean;
  seen: Set<string>;
  seenOrder: string[];
  seenHead: number;
  /** Tool calls by tool_use id, until their result comes: the name and input the PostToolUse payload repeats. */
  tools: Map<string, { name: string; input: Json }>;
  /** The last assistant message whose turn end was reported (its later lines never report it again). */
  stoppedMsg: string;
  /** Lines with a timestamp before this only count as seen (a resumed session's history); 0: none. */
  cutoff: number;
}

export interface FeedOptions {
  /** These bytes start at the log's first byte (a first copy, or a copy started again). */
  fromStart: boolean;
  /**
   * When CodeWorks began following the session (ms). Used only when the converter has never seen the session and the
   * bytes start at the log's first byte: earlier lines are history, and are only marked as seen.
   */
  since?: number;
  /** The session's project name as CodeWorks shows it, for a box whose project folders aren't known here. */
  fallbackProject?: string;
  /**
   * Only when the converter has never seen the session and the bytes don't start at the log's first byte (CodeWorks was
   * restarted with a copy already there): the copy's bytes after its last newline, which begin the line the new bytes end
   * (null: that line is too long to read, and is skipped up to its end).
   */
  startPartial?: () => Buffer | null;
}

export class LogEvents {
  private sessions = new Map<string, SessionState>();

  constructor(private o: { boxes?: () => LogEventsBox[]; clock?: () => number } = {}) {}

  /** Forget a session (its copy is no longer followed). */
  forget(box: string, sessionId: string): void { this.sessions.delete(`${box}/${sessionId}`); }

  /** How many sessions are followed (for tests). */
  get size(): number { return this.sessions.size; }

  /**
   * The events for the new bytes of a box session's main log. Only complete lines are read; the rest waits for the next
   * bytes. Never throws for anything in the bytes.
   */
  feed(box: string, sessionId: string, bytes: Buffer, opts: FeedOptions): NewCwEvent[] {
    const key = `${box}/${sessionId}`;
    let st = this.sessions.get(key);
    if (!st) {
      st = { partial: Buffer.alloc(0), skipping: false, seen: new Set(), seenOrder: [], seenHead: 0, tools: new Map(), stoppedMsg: '', cutoff: 0 };
      if (opts.fromStart && opts.since) st.cutoff = opts.since;
      if (!opts.fromStart && opts.startPartial) {
        let head: Buffer | null;
        try { head = opts.startPartial(); } catch { head = Buffer.alloc(0); }
        if (head === null || head.length > MAX_LINE_BYTES) st.skipping = true;
        else st.partial = Buffer.from(head);
      }
      this.sessions.set(key, st);
    } else if (opts.fromStart) {
      // The copy started again at the first byte: whatever was half-read belongs to the old log.
      st.partial = Buffer.alloc(0);
      st.skipping = false;
    }
    const out: NewCwEvent[] = [];
    const ctx: LineCtx = { box, sessionId, st, out, pending: null, project: this.projectFn(box, opts.fallbackProject) };
    let data = st.partial.length ? Buffer.concat([st.partial, bytes]) : bytes;
    let start = 0;
    for (;;) {
      const nl = data.indexOf(0x0a, start);
      if (nl < 0) break;
      if (st.skipping) st.skipping = false; // the end of an over-long line
      else if (nl > start) this.line(ctx, data.subarray(start, nl));
      start = nl + 1;
    }
    data = data.subarray(start);
    if (st.skipping) st.partial = Buffer.alloc(0);
    else if (data.length > MAX_LINE_BYTES) { st.partial = Buffer.alloc(0); st.skipping = true; }
    else st.partial = Buffer.from(data); // a copy: never hold on to the whole chunk for a short tail
    flushStop(ctx);
    return out;
  }

  private projectFn(box: string, fallback?: string): (cwd: string) => string {
    let roots: string[] | undefined;
    try { roots = this.o.boxes?.().find((b) => b.id === box)?.projectRoots; } catch { roots = undefined; }
    if (!roots) return () => fallback ?? '';
    const r: ProjectRoots = [...roots];
    // As the report socket did: a folder outside the box's roots keeps its full path (never "~": this server's home folder
    // means nothing on the box), and every name is prefixed with the box's id.
    return (cwd) => { const name = cwd ? projectOf(cwd, r, '') : ''; return name ? `${box}:${name}` : (fallback ?? ''); };
  }

  private line(ctx: LineCtx, raw: Buffer): void {
    let rec: unknown;
    try { rec = JSON.parse(raw.toString('utf8')); } catch { return; }
    if (!isObj(rec)) return;
    const type = str(rec.type);
    if (type !== 'user' && type !== 'assistant') return;
    if (rec.isSidechain === true) return;
    // A line of another session (only the followed log's own session is reported).
    if (rec.sessionId !== undefined && rec.sessionId !== ctx.sessionId) return;
    const msg = isObj(rec.message) ? rec.message : null;
    if (!msg) return;

    const st = ctx.st;
    const lineKey = UUID.test(str(rec.uuid)) ? str(rec.uuid) : crypto.createHash('sha256').update(raw).digest('base64');
    if (st.seen.has(lineKey)) return;
    remember(st, lineKey);

    const now = (this.o.clock ?? Date.now)();
    const parsed = Date.parse(str(rec.timestamp));
    if (st.cutoff && Number.isFinite(parsed) && parsed < st.cutoff) return; // history: seen, nothing reported
    // The line's own time (a box's clock a little ahead never puts an event in the future).
    const ts = Number.isFinite(parsed) ? Math.min(parsed, now) : now;
    const sid = ctx.sessionId;
    const cwd = path.posix.isAbsolute(str(rec.cwd)) ? path.posix.normalize(str(rec.cwd)) : '';
    const base: Json = { session_id: sid, cwd };
    if (str(rec.permissionMode)) base.permission_mode = str(rec.permissionMode);
    if (str(rec.effort)) base.effort = { level: str(rec.effort) };

    // A line of another message ends the turn-end report waiting for more of its message's lines.
    const msgId = str(msg.id);
    if (ctx.pending && !(type === 'assistant' && msgId === ctx.pending.msgId)) flushStop(ctx);

    if (type === 'user') this.userLine(ctx, rec, msg, base, ts);
    else this.assistantLine(ctx, rec, msg, base, ts);
  }

  private userLine(ctx: LineCtx, rec: Json, msg: Json, base: Json, ts: number): void {
    if (rec.isCompactSummary === true) { emit(ctx, { ...base, hook_event_name: 'PostCompact' }, ts); return; }
    if (rec.isMeta === true) return;
    const c = msg.content;
    if (typeof c === 'string') { this.prompt(ctx, c, base, ts); return; }
    if (!Array.isArray(c)) return;
    const results = c.filter((b): b is Json => isObj(b) && b.type === 'tool_result');
    if (results.length) {
      for (const b of results) {
        const id = str(b.tool_use_id);
        const call = ctx.st.tools.get(id);
        ctx.st.tools.delete(id);
        const p: Json = { ...base, tool_name: call?.name ?? '', tool_input: call?.input ?? {}, tool_use_id: id };
        if (b.is_error === true) emit(ctx, { ...p, hook_event_name: 'PostToolUseFailure', error: resultText(b.content) }, ts);
        else emit(ctx, { ...p, hook_event_name: 'PostToolUse', tool_response: results.length === 1 && rec.toolUseResult !== undefined ? rec.toolUseResult : resultText(b.content) }, ts);
      }
      return;
    }
    const text = c.filter((b): b is Json => isObj(b) && b.type === 'text').map((b) => str(b.text)).join('\n');
    const images = c.filter((b) => isObj(b) && b.type === 'image').length;
    if (!text.trim() && !images) return;
    this.prompt(ctx, text.trim() || (images === 1 ? '[Image]' : `[${images} images]`), base, ts);
  }

  private prompt(ctx: LineCtx, text: string, base: Json, ts: number): void {
    const t = text.trim();
    if (!t) return;
    // "[Request interrupted by user…]" is Claude Code's own note, not a prompt (and no hook reports an interrupt).
    if (/^\[Request interrupted by user/.test(t)) return;
    // Slash-command echoes, their output, reminders and hook output are not prompts; a background task's notice is (its
    // UserPromptSubmit is what normalize.ts summarises as "Background task …").
    if (isMetaPrompt(t) && !t.startsWith('<task-notification>')) return;
    // A "!" command typed in the terminal (bash mode) and its output: Claude Code's own lines, not a prompt to Claude.
    if (/^<bash-(input|stdout|stderr)>/.test(t)) return;
    emit(ctx, { ...base, hook_event_name: 'UserPromptSubmit', prompt: t }, ts);
  }

  private assistantLine(ctx: LineCtx, rec: Json, msg: Json, base: Json, ts: number): void {
    const blocks = Array.isArray(msg.content) ? msg.content.filter(isObj) : [];
    const text = blocks.filter((b) => b.type === 'text').map((b) => str(b.text)).join('\n').trim();
    if (rec.isApiErrorMessage === true) {
      emit(ctx, { ...base, hook_event_name: 'StopFailure', error: text || str(rec.error) || 'API error' }, ts);
      return;
    }
    if (str(msg.model).startsWith('<')) return; // "<synthetic>": Claude Code's own placeholder, not Claude's reply
    for (const b of blocks) {
      if (b.type !== 'tool_use') continue;
      const id = str(b.id);
      const name = str(b.name);
      const input = isObj(b.input) ? b.input : {};
      if (id) {
        if (ctx.st.tools.size >= MAX_OPEN_TOOLS) ctx.st.tools.delete(ctx.st.tools.keys().next().value as string);
        ctx.st.tools.set(id, { name, input });
      }
      emit(ctx, { ...base, hook_event_name: 'PreToolUse', tool_name: name, tool_input: input, tool_use_id: id }, ts);
    }
    const stop = str(msg.stop_reason);
    const msgId = str(msg.id);
    if (!stop || NOT_TURN_END.has(stop)) return;
    if (msgId && msgId === ctx.st.stoppedMsg) return; // this message's turn end was reported already
    // Claude writes one line per content block, all with the message's stop_reason: the turn end is reported once, after
    // the message's last line read here, with its text.
    if (ctx.pending && ctx.pending.msgId === msgId && msgId) { if (text) ctx.pending.texts.push(text); ctx.pending.ts = ts; return; }
    ctx.pending = { msgId, texts: text ? [text] : [], base, ts };
    if (!msgId) flushStop(ctx);
  }
}

interface LineCtx {
  box: string;
  sessionId: string;
  st: SessionState;
  out: NewCwEvent[];
  pending: PendingStop | null;
  project: (cwd: string) => string;
}

function flushStop(ctx: LineCtx): void {
  const p = ctx.pending;
  if (!p) return;
  ctx.pending = null;
  if (p.msgId) ctx.st.stoppedMsg = p.msgId;
  emit(ctx, { ...p.base, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: p.texts.join('\n') }, p.ts);
}

function emit(ctx: LineCtx, payload: Json, ts: number): void {
  const cwd = str(payload.cwd);
  const ev = normalizeHook(payload as HookPayload, [], ts);
  ctx.out.push({ ...ev, project: ctx.project(cwd), host: ctx.box });
}

function remember(st: SessionState, key: string): void {
  st.seen.add(key);
  st.seenOrder.push(key);
  if (st.seen.size > MAX_SEEN_LINES) {
    st.seen.delete(st.seenOrder[st.seenHead]);
    st.seenHead++;
    // Drop the forgotten part of the order now and then, not on every line.
    if (st.seenHead > MAX_SEEN_LINES) { st.seenOrder = st.seenOrder.slice(st.seenHead); st.seenHead = 0; }
  }
}

/** A tool_result's content as text (a string, or text blocks). */
function resultText(c: unknown): string {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.filter(isObj).filter((b) => b.type === 'text').map((b) => str(b.text)).join('\n');
  return '';
}
