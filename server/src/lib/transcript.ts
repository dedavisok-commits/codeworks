import { describeTool } from './normalize.js';

/** Pure parsing of Claude Code JSONL transcripts (~/.claude/projects/<dir>/<session>.jsonl). */

export interface ToolRef {
  name: string; summary: string;
  /** The tool call's id in the log: how the Conversation window asks for the step's detail (GET /api/history/:id/step). */
  id?: string;
  /** Its result came back as an error (a failed command, a refused permission). */
  failed?: true;
}
/** A question Claude asked (one of an AskUserQuestion call) with what came of it. */
export interface AskRow {
  question: string; header?: string;
  /** As Claude got it. */
  answer?: string;
  /** Closed without an answer (Esc, Don't answer, or a message sent instead). Neither set: still open. */
  declined?: true;
  /** The options the question offered (at most 8, cut short), so a kept decision can list the ones not chosen. */
  options?: Array<{ label: string; description?: string }>;
}
/** A row that is neither of them talking: a helper's notice, a compaction. Only with AccumulatorOptions.notices. */
export interface NoticeRow {
  kind: 'helper' | 'compact';
  title: string;
  /** More to open (a helper's result), with secrets taken out by whoever reads the log for the page. */
  detail?: string;
  /** The task it is about: two runs may say the same words. */
  task?: string;
}
/**
 * A file Claude sent the owner with SendUserFile. That tool delivers to the Claude app's view of the session, so
 * CodeWorks shows it in the Conversation window too (served by GET /api/history/:id/sent-file?tool=&i=).
 */
export interface SentFile { tool: string; index: number; name: string; path: string; caption?: string }
export interface TranscriptMessage {
  role: 'user' | 'assistant' | 'notice';
  text: string;
  ts: number;
  tools: ToolRef[];
  files?: SentFile[];
  model?: string;
  /** The questions Claude asked in this message. */
  asks?: AskRow[];
  /** role 'notice': what it says. */
  notice?: NoticeRow;
  /** role 'user', but the owner didn't send it (a helper's message, Claude Code's own note): the Conversation window
   *  shows it in green. Only with AccumulatorOptions.notices, so every other reader gets what it always got. */
  notOwner?: true;
}

/** The files of one SendUserFile call (at most 20; paths only, nothing is read here). */
export function sentFilesOf(toolId: string, input: Record<string, unknown>): SentFile[] {
  if (!toolId || !Array.isArray(input.files)) return [];
  const caption = typeof input.caption === 'string' && input.caption.trim() ? input.caption.trim().slice(0, 500) : undefined;
  return input.files.slice(0, 20).flatMap((p, index) => (typeof p === 'string' && p.startsWith('/')
    ? [{ tool: toolId, index, name: p.split('/').pop() || p, path: p, ...(caption ? { caption } : {}) }]
    : []));
}
/** A question's options, cut to what a decision file lists: at most 8, labels to 200 and descriptions to 400 characters. */
function optionsOf(raw: unknown): { options?: NonNullable<AskRow['options']> } {
  if (!Array.isArray(raw)) return {};
  const options = raw.slice(0, 8).flatMap((o) => (isObj(o) && typeof o.label === 'string' && o.label
    ? [{ label: o.label.slice(0, 200), ...(typeof o.description === 'string' && o.description ? { description: o.description.slice(0, 400) } : {}) }] : []));
  return options.length ? { options } : {};
}
/** The questions of an AskUserQuestion call, as rows. */
function asksOf(input: Record<string, unknown> | undefined): AskRow[] {
  const qs = input?.questions;
  if (!Array.isArray(qs)) return [];
  return qs.flatMap((q) => (isObj(q) && typeof q.question === 'string' ? [{ question: q.question, ...(typeof q.header === 'string' ? { header: q.header } : {}), ...optionsOf(q.options) }] : []));
}

export interface TokenUsage { inputTokens: number; outputTokens: number; cacheRead: number; cacheCreate: number; contextTokens: number }
export interface CostState { totalCostUSD: number; totalDuration?: number; linesAdded?: number; linesRemoved?: number }

export const MAX_MESSAGE_CHARS = 20_000;

const META_PROMPT = /^\s*<(task-notification|command-[a-z-]+|local-command-[a-z-]+|system-reminder|user-prompt-submit-hook)\b/i;

/** Prompts the user did not type: background-task notices, slash-command echoes, hook output. */
export function isMetaPrompt(text: string): boolean {
  return META_PROMPT.test(text);
}

/** Senders Claude Code names in a log entry's `origin.kind` that are never the owner (its SDKMessageOrigin). Not here:
 *  human (the owner), plugin (below), and channel and any new kind (they can't be told apart from the owner). */
const NOT_OWNER_KINDS = new Set(['peer', 'task-notification', 'coordinator', 'auto-continuation', 'unclassified']);
/** The bridge mod's own reminder (waitingOnYouText.ts idlePrompt), sent by its timer. Its other prompts carry a button the
 *  owner pressed, and so does a reminder joined with a console job he just decided (consoleJobs.ts handText). One that
 *  repeats what he typed in Waiting On You is his too: that is always inside «», and nothing else is (waitingOnYouText.ts
 *  quoted, plain). An item's own text (title, details, steps, links) isn't that: it is the list's, whoever wrote it. */
const BRIDGE_REMINDER = /^\[Waiting On You\] Reminder: /;
const CONSOLE_DECISION = /\n\n[^\n]{1,100} (?:approved|declined|stopped) console job k\d+ \(/;
/** A whole message that is one wrapper and nothing else: words before or after it are the owner's. Real ones have a few
 *  attributes; with no limit, millions of them ran out of stack. */
const WHOLE_WRAPPER = /^<(agent-message|cross-session-message)(?: [a-z-]+="[^"]*"){1,20}>[\s\S]*<\/\1>$/;
const OUT = '<bash-stdout>', OUT_END = '</bash-stdout>', ERR = '<bash-stderr>', ERR_END = '</bash-stderr>';
/**
 * A whole message that is a shell line's output: one block of each kind at most, and no words outside them. It looks only
 * at the tags, never with one pattern over the text: that ran out of stack on 10 MB of output and stopped the whole read.
 */
function isBashOutput(text: string): boolean {
  if (!text.startsWith(OUT) && !text.startsWith(ERR)) return false;
  const tags = (text.match(/<\/?bash-std(?:out|err)>/g) ?? []).join('');
  if (tags === OUT + OUT_END) return text.endsWith(OUT_END);
  if (tags === ERR + ERR_END) return text.endsWith(ERR_END);
  return tags === OUT + OUT_END + ERR + ERR_END && text.endsWith(ERR_END) && text.includes(OUT_END + ERR);
}
const INTERRUPTED = new Set(['[Request interrupted by user]', '[Request interrupted by user for tool use]']);

/**
 * Did someone or something other than the owner send this? `src` is what carries the sender's fields: the log line, or a
 * queued_command's attachment. Claude Code's own fields decide; the text is read only when there are none (older logs),
 * and then only a whole message in Claude Code's own wrapping counts. In doubt it is the owner's.
 */
export function notFromOwner(src: Record<string, unknown>, text: string, content?: unknown): boolean {
  const origin = isObj(src.origin) ? src.origin : null;
  const kind = origin ? str(origin.kind) : '';
  if (kind === 'plugin') return origin?.name === 'codeworks-bridge' && BRIDGE_REMINDER.test(text) && !text.includes('«') && !CONSOLE_DECISION.test(text);
  if (kind) return NOT_OWNER_KINDS.has(kind);
  if (src.promptSource === 'typed' || src.promptSource === 'queued' || src.humanTurn === true) return false;
  if (src.isMeta === true) return true; // for a queued entry with no origin
  // Claude Code writes the interrupt note as a lone text block; typed words without a picture are a plain string.
  if (Array.isArray(content)) return content.length === 1 && INTERRUPTED.has(text);
  const tag = WHOLE_WRAPPER.exec(text)?.[1];
  return tag ? text.indexOf(`</${tag}>`) === text.length - tag.length - 3 : isBashOutput(text);
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function clip(s: string): string {
  return s.length > MAX_MESSAGE_CHARS ? s.slice(0, MAX_MESSAGE_CHARS) + '\n…[truncated]' : s;
}

export function parseUsage(u: unknown): TokenUsage | null {
  if (!isObj(u)) return null;
  const inputTokens = num(u.input_tokens);
  const cacheRead = num(u.cache_read_input_tokens);
  const cacheCreate = num(u.cache_creation_input_tokens);
  return { inputTokens, outputTokens: num(u.output_tokens), cacheRead, cacheCreate, contextTokens: inputTokens + cacheRead + cacheCreate };
}

export interface AccumulatorOptions {
  /** Keep message bodies (needed for the detail view and search; the live tailer only needs usage). */
  keepMessages?: boolean;
  /** Project cwd used to shorten paths in tool summaries. */
  cwd?: string;
  /** Also keep rows for helpers' notices and compactions (role 'notice'), and mark what the owner didn't send
   *  (notOwner); the Conversation window asks for both. */
  notices?: boolean;
}

/** What a helper's notice says: `<task-notification>` … `<summary>` … `<result>` … (Claude Code 2.1.312). */
export function parseTaskNotice(text: string): NoticeRow | null {
  if (!/^\s*<task-notification>/.test(text)) return null;
  const tag = (t: string) => new RegExp(`<${t}>([\\s\\S]*?)</${t}>`).exec(text)?.[1]?.trim() ?? '';
  const title = tag('summary').replace(/\s+/g, ' ').slice(0, 300);
  if (!title) return null;
  const detail = tag('result');
  const task = tag('task-id');
  return { kind: 'helper', title, ...(detail ? { detail: detail.slice(0, 8000) } : {}), ...(task ? { task } : {}) };
}

/**
 * Feeds on JSONL lines one at a time. Claude writes one line per content block, so the lines of a
 * single assistant response (same message.id) are merged into one message.
 */
export class TranscriptAccumulator {
  readonly messages: TranscriptMessage[] = [];
  messageCount = 0;
  sessionId = '';
  cwd = '';
  aiTitle = '';
  firstPrompt = '';
  model = '';
  usage: TokenUsage | null = null;
  usageAt = 0;
  cost: CostState | null = null;
  compactions: number[] = [];
  firstTs = 0;
  lastTs = 0;
  private lastAssistantId = '';
  private lastAssistant: TranscriptMessage | null = null;
  /** Tool calls waiting for their result, by id (only while messages are kept). */
  private calls = new Map<string, { tool: ToolRef; asks?: AskRow[] }>();
  private noticesSeen = new Set<string>();

  constructor(private opts: AccumulatorOptions = {}) {}

  /** Feed a whole chunk of JSONL text. */
  feedAll(jsonl: string): this {
    let start = 0;
    while (start < jsonl.length) {
      let end = jsonl.indexOf('\n', start);
      if (end < 0) end = jsonl.length;
      if (end > start) this.feed(jsonl.slice(start, end));
      start = end + 1;
    }
    return this;
  }

  /** Returns false for blank or unparseable lines. */
  feed(line: string): boolean {
    const t = line.trim();
    if (!t || t[0] !== '{') return false;
    let rec: unknown;
    try { rec = JSON.parse(t); } catch { return false; }
    if (!isObj(rec)) return false;
    this.feedRecord(rec);
    return true;
  }

  feedRecord(rec: Json): void {
    const type = str(rec.type);
    const ts = typeof rec.timestamp === 'string' ? Date.parse(rec.timestamp) : NaN;
    if (Number.isFinite(ts)) {
      if (!this.firstTs) this.firstTs = ts;
      if (ts > this.lastTs) this.lastTs = ts;
    }
    if (!this.sessionId && typeof rec.sessionId === 'string') this.sessionId = rec.sessionId;
    if (!this.cwd && typeof rec.cwd === 'string' && rec.cwd) this.cwd = rec.cwd;
    const at = Number.isFinite(ts) ? ts : 0;

    switch (type) {
      case 'ai-title':
        if (str(rec.aiTitle)) this.aiTitle = str(rec.aiTitle);
        return;
      case 'cost-state':
        this.cost = { totalCostUSD: num(rec.totalCostUSD), totalDuration: num(rec.totalDuration) || undefined, linesAdded: num(rec.totalLinesAdded), linesRemoved: num(rec.totalLinesRemoved) };
        return;
      case 'system':
        if (rec.subtype === 'compact_boundary') {
          this.compactions.push(at || this.lastTs);
          const how = isObj(rec.compactMetadata) ? str(rec.compactMetadata.trigger) : '';
          this.pushNotice({ kind: 'compact', title: `Claude compacted the conversation here${how === 'auto' ? ' (automatically)' : how === 'manual' ? ' (you asked)' : ''}` }, at || this.lastTs);
        }
        return;
      case 'user': return this.feedUser(rec, at);
      case 'attachment': return this.feedAttachment(rec, at);
      case 'assistant': return this.feedAssistant(rec, at);
    }
  }

  private feedUser(rec: Json, ts: number) {
    if (rec.isSidechain === true) return;
    const msg = isObj(rec.message) ? rec.message : null;
    if (!msg) return;
    if (rec.isCompactSummary === true) { this.compactions.push(ts || this.lastTs); return; }
    let text = '';
    const c = msg.content;
    if (typeof c === 'string') text = c;
    else if (Array.isArray(c)) {
      // tool_result-only lines are not user prompts
      text = c.filter((b) => isObj(b) && b.type === 'text').map((b) => str((b as Json).text)).join('\n');
      for (const b of c) if (isObj(b) && b.type === 'tool_result') this.settleCall(b, rec.toolUseResult);
    }
    text = text.trim();
    const notice = parseTaskNotice(text);
    if (notice) this.pushNotice(notice, ts);
    // A slash command the owner typed is stored as <command-name>/login</command-name>…: show it as what he typed.
    const cmd = /^<command-name>(\/[^<]+)<\/command-name>/.exec(text);
    if (cmd) text = cmd[1].trim() + (/<command-args>([^<]+)<\/command-args>/.exec(text)?.[1] ? ' ' + /<command-args>([^<]+)<\/command-args>/.exec(text)![1].trim() : '');
    if (!text || rec.isMeta === true || isMetaPrompt(text)) return;
    this.pushUser(text, ts, () => notFromOwner(rec, text, c));
  }

  /** Messages the owner sends while Claude is working are stored as "queued_command" attachments, not user lines. So are
   *  helpers' and other sessions' messages that come in then (origin "peer", isMeta). */
  private feedAttachment(rec: Json, ts: number) {
    if (rec.isSidechain === true) return;
    const a = isObj(rec.attachment) ? rec.attachment : null;
    if (!a || a.type !== 'queued_command') return;
    const noticed = parseTaskNotice(str(a.prompt));
    if (noticed) this.pushNotice(noticed, ts);
    const origin = isObj(a.origin) ? str(a.origin.kind) : '';
    if (origin !== 'human' && str(a.commandMode) !== 'prompt') return; // task notifications etc. are not the owner's words
    const text = str(a.prompt).trim();
    if (!text || isMetaPrompt(text)) return;
    this.pushUser(text, ts, () => notFromOwner(a, text));
  }

  /** One row per notice: the same one reaches the log as a queued command and again as a user line. */
  private pushNotice(notice: NoticeRow, ts: number) {
    if (!this.opts.keepMessages || !this.opts.notices) return;
    const key = notice.kind === 'helper' ? `${notice.task ?? ''}|${notice.title}` : `${notice.kind}:${ts}`;
    if (this.noticesSeen.has(key)) return;
    this.noticesSeen.add(key);
    this.lastAssistantId = '';
    this.lastAssistant = null;
    this.messages.push({ role: 'notice', text: '', ts, tools: [], notice });
  }

  /** A tool's result came: mark a failure, and fill in the answer to a question. */
  private settleCall(b: Json, result: unknown) {
    const call = this.calls.get(str(b.tool_use_id));
    if (!call) return;
    this.calls.delete(str(b.tool_use_id));
    const failed = b.is_error === true;
    if (!call.asks) { if (failed) call.tool.failed = true; return; }
    const answers = isObj(result) && isObj(result.answers) ? result.answers : {};
    for (const q of call.asks) {
      const a = answers[q.question];
      if (!failed && typeof a === 'string') q.answer = a;
      else q.declined = true;
    }
  }

  private pushUser(text: string, ts: number, notOwner: () => boolean) {
    this.messageCount++;
    this.lastAssistantId = '';
    this.lastAssistant = null;
    if (!this.firstPrompt && !text.startsWith('/')) this.firstPrompt = text; // a slash command is never the title
    if (this.opts.keepMessages) this.messages.push({ role: 'user', text: clip(text), ts, tools: [], ...(this.opts.notices && notOwner() ? { notOwner: true as const } : {}) });
  }

  private feedAssistant(rec: Json, ts: number) {
    if (rec.isSidechain === true) return;
    const msg = isObj(rec.message) ? rec.message : null;
    if (!msg) return;
    const model = str(msg.model);
    const real = !!model && !model.startsWith('<'); // "<synthetic>" carries no usage
    if (real) this.model = model;
    const usage = real ? parseUsage(msg.usage) : null;
    if (usage && (usage.contextTokens > 0 || usage.outputTokens > 0)) { this.usage = usage; this.usageAt = ts; }

    const id = str(msg.id);
    const blocks = Array.isArray(msg.content) ? msg.content : [];
    const texts: string[] = [];
    const tools: ToolRef[] = [];
    const files: SentFile[] = [];
    const asks: AskRow[] = [];
    for (const b of blocks) {
      if (!isObj(b)) continue;
      if (b.type === 'text' && str(b.text).trim()) texts.push(str(b.text).trim());
      else if (b.type === 'tool_use') {
        const name = str(b.name);
        const input = isObj(b.input) ? b.input : undefined;
        const id = str(b.id);
        const tool: ToolRef = { name, summary: describeTool(name, input, this.opts.cwd ?? this.cwd), ...(id ? { id } : {}) };
        tools.push(tool);
        if (name === 'SendUserFile' && input) files.push(...sentFilesOf(id, input));
        const mine = name === 'AskUserQuestion' ? asksOf(input) : [];
        asks.push(...mine);
        if (id && this.opts.keepMessages) this.calls.set(id, { tool, ...(mine.length ? { asks: mine } : {}) });
      }
    }
    if (!texts.length && !tools.length) return; // thinking-only line

    const merge = !!id && id === this.lastAssistantId;
    if (!merge) this.messageCount++;
    this.lastAssistantId = id;
    if (!this.opts.keepMessages) return;
    if (merge && this.lastAssistant) {
      if (texts.length) this.lastAssistant.text = clip([this.lastAssistant.text, ...texts].filter(Boolean).join('\n\n'));
      this.lastAssistant.tools.push(...tools);
      if (files.length) this.lastAssistant.files = [...(this.lastAssistant.files ?? []), ...files];
      if (asks.length) this.lastAssistant.asks = [...(this.lastAssistant.asks ?? []), ...asks];
    } else {
      this.lastAssistant = { role: 'assistant', text: clip(texts.join('\n\n')), ts, tools, model: real ? model : undefined, ...(files.length ? { files } : {}), ...(asks.length ? { asks } : {}) };
      this.messages.push(this.lastAssistant);
    }
  }

  /** ai-title when present, else the first real prompt. */
  get title(): string {
    const t = this.aiTitle || this.firstPrompt.replace(/\s+/g, ' ').trim();
    return t.length > 100 ? t.slice(0, 99) + '…' : t;
  }
}

export interface ParsedTranscript {
  messages: TranscriptMessage[];
  messageCount: number;
  title: string;
  model: string;
  usage: TokenUsage | null;
  cost: CostState | null;
  compactions: number[];
  cwd: string;
  sessionId: string;
  firstTs: number;
  lastTs: number;
}

export function parseTranscript(jsonl: string, opts: AccumulatorOptions = { keepMessages: true }): ParsedTranscript {
  const acc = new TranscriptAccumulator(opts).feedAll(jsonl);
  return {
    messages: acc.messages, messageCount: acc.messageCount, title: acc.title, model: acc.model, usage: acc.usage, cost: acc.cost,
    compactions: acc.compactions, cwd: acc.cwd, sessionId: acc.sessionId, firstTs: acc.firstTs, lastTs: acc.lastTs,
  };
}

/** "Context 123k tokens · out 4.5k" */
export function usageSummary(u: TokenUsage): string {
  const k = (n: number) => (n >= 1_000_000 ? `${(n / 1e6).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  return `Context ${k(u.contextTokens)} tokens · out ${k(u.outputTokens)}`;
}
