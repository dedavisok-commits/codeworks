import os from 'node:os';
import { redact } from '../services/stepDetail.js';
export { plainLink } from './plainLink.js';

/**
 * The hook events of "Hear more, read the screen less": Elicitation, PermissionDenied, InstructionsLoaded,
 * ConfigChange and FileChanged. Their payload fields were seen in a real Claude Code 2.1.316 run (Elicitation,
 * InstructionsLoaded, ConfigChange, FileChanged) or taken from Claude Code's hooks page (PermissionDenied: auto mode refused
 * nothing in the test run, so no live payload; the fields are the page's). This file turns them into one plain line each
 * and keeps what is stored free of anything secret: a form's fields are reduced to their names, and text that looks like a
 * key is taken out (redact).
 */

/**
 * Events that say something about a session's files, not that Claude is working: they come at start, or from a file watcher
 * while the session sits idle. They are stored and shown (Activity, Timeline) but never count as "Claude is running" (the
 * folder-trust question), as work time, or as having heard from Claude (the stuck watch).
 */
export const PASSIVE_HOOK_KINDS: ReadonlySet<string> = new Set(['instructions_loaded', 'config_change', 'file_changed']);

/** Notification types that come after an MCP question is over (the needs-you pattern matches them too, so they are told apart first). */
export const ELICITATION_OVER = /^elicitation_(?:complete|response)$/;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const oneLine = (s: string, max = 140): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
};
const safe = (s: string, max?: number): string => oneLine(redact(s), max);

/** A file path as a person reads it: inside the session's folder relative to it, inside the home folder as ~/…. */
export function shortPath(p: string, cwd = '', home = os.homedir()): string {
  if (!p) return '';
  if (cwd && p.startsWith(cwd + '/')) return p.slice(cwd.length + 1);
  if (home && home !== '/' && p.startsWith(home + '/')) return '~/' + p.slice(home.length + 1);
  return p;
}

const host = (u: string): string => { try { return new URL(u).host; } catch { return ''; } };

export function elicitationSummary(p: Record<string, unknown>): string {
  const server = safe(str(p.mcp_server_name), 60) || 'an MCP server';
  const msg = safe(str(p.message), 120);
  if (str(p.mode) === 'url') {
    const h = host(str(p.url));
    return `${server} asks you to sign in${h ? ` (${h})` : ''}${msg ? `: ${msg}` : ''}`;
  }
  return `${server} asks: ${msg || 'a question'}`;
}

/** What is kept of an Elicitation: no form (only the names of its fields), the sign-in link as given. */
export function elicitationPayload(p: Record<string, unknown>): Record<string, unknown> {
  const { requested_schema: schema, url, message, ...rest } = p;
  const props = schema && typeof schema === 'object' ? (schema as { properties?: unknown }).properties : undefined;
  const fields = props && typeof props === 'object' ? Object.keys(props).slice(0, 20).map((k) => k.slice(0, 60)) : [];
  return { ...rest, message: safe(str(message), 500), ...(str(url) ? { url: str(url).slice(0, 2000) } : {}), ...(fields.length ? { fields } : {}) };
}

export function permissionDeniedSummary(p: Record<string, unknown>, toolLine: string): string {
  const reason = safe(str(p.reason), 160);
  return safe(`Auto mode refused: ${toolLine}`, 200) + (reason ? ` — ${reason}` : '');
}

/** Every string in a value, nested ones too, with what looks secret taken out first and only then cut to `max`. */
function redactDeep(v: unknown, max: number, depth = 0): unknown {
  if (typeof v === 'string') return redact(v).slice(0, max);
  if (depth > 6 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => redactDeep(x, max, depth + 1));
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, redactDeep(x, max, depth + 1)]));
}

/** The tool input of a refusal can hold a key in a command (or deeper in it), and the reason can quote it: both go through redact. */
export function permissionDeniedPayload(p: Record<string, unknown>): Record<string, unknown> {
  const reason = typeof p.reason === 'string' ? { reason: redactDeep(p.reason, 2000) } : {};
  const input = p.tool_input;
  if (input === undefined) return { ...p, ...reason };
  return { ...p, ...reason, tool_input: redactDeep(input, 4000) };
}

const SOURCE: Record<string, string> = {
  user_settings: 'your Claude Code settings (~/.claude/settings.json)',
  project_settings: "this project's settings",
  local_settings: "this project's local settings",
  policy_settings: 'the managed policy settings',
  skills: 'a skill file',
};
/** `own`: CodeWorks wrote that file a moment ago (Reinstall, the session guard, the update at start). */
export function configChangeSummary(p: Record<string, unknown>, cwd: string, own: boolean): string {
  const source = str(p.source);
  if (own && source === 'user_settings') return "CodeWorks updated its hooks in your Claude Code settings";
  const file = shortPath(str(p.file_path), cwd);
  return `Settings changed under this session: ${SOURCE[source] ?? (source || 'a settings file')}${file && source !== 'user_settings' ? ` (${safe(file, 100)})` : ''}`;
}

export function fileChangedSummary(p: Record<string, unknown>, cwd: string): string {
  const what = ({ add: 'was created', unlink: 'was deleted' } as Record<string, string>)[str(p.event)] ?? 'changed';
  return `${safe(shortPath(str(p.file_path), cwd), 100) || 'A watched file'} ${what} while this session runs`;
}

const WHY: Record<string, string> = {
  session_start: 'at start', nested_traversal: 'folder entered', path_glob_match: 'matched a file', include: 'included', compact: 'after compacting',
};
/** One InstructionsLoaded row, or a merged one (`files` set by InstructionBatcher). */
export function instructionsSummary(p: Record<string, unknown>, cwd: string): string {
  const files = Array.isArray(p.files) ? p.files.filter((f): f is string => typeof f === 'string') : [];
  const why = WHY[str(p.load_reason)] ?? (str(p.load_reason) || 'loaded');
  if (files.length === 0) return `Rules file loaded (${why}): ${safe(shortPath(str(p.file_path), cwd), 120)}`;
  const names = files.slice(0, 2).map((f) => shortPath(f, cwd));
  const more = files.length > 2 ? ` and ${files.length - 2} more` : '';
  return `${files.length === 1 ? 'Rules file' : `${files.length} rules files`} loaded (${why}): ${safe(names.join(', '), 120)}${more}`;
}

const MAX_FILES = 40;
/**
 * InstructionsLoaded comes once per rules file, a dozen at the start of one session. They are merged into one row per
 * session and reason: the first file starts a short wait, the files that come inside it join, and one event with `files`
 * (and `count`, `memory_types`) goes on. A lone file goes on as it came.
 */
export class InstructionBatcher<T = undefined> {
  private readonly open = new Map<string, { body: Record<string, unknown>; tag: T; at: number; files: string[]; types: Set<string>; timer: NodeJS.Timeout }>();
  /** `emit` gets the merged body, what the first file's `add` was given with it (the key holder, say) and when that first file arrived (the row's time, not the flush's). */
  constructor(private readonly emit: (body: Record<string, unknown>, tag: T, at: number) => void, private readonly waitMs = 1500, private readonly now: () => number = Date.now) {}

  add(body: Record<string, unknown>, tag: T): void {
    const key = `${str(body.session_id)}|${str(body.agent_id)}|${str(body.load_reason)}`;
    let b = this.open.get(key);
    if (!b) {
      b = { body, tag, at: this.now(), files: [], types: new Set(), timer: setTimeout(() => this.flush(key), this.waitMs) };
      b.timer.unref?.();
      this.open.set(key, b);
    }
    if (str(body.file_path) && b.files.length < MAX_FILES) b.files.push(str(body.file_path));
    if (str(body.memory_type)) b.types.add(str(body.memory_type));
  }

  private flush(key: string): void {
    const b = this.open.get(key);
    if (!b) return;
    this.open.delete(key);
    clearTimeout(b.timer);
    const { file_path: _f, memory_type: _m, trigger_file_path: _t, parent_file_path: _p, globs: _g, ...rest } = b.body;
    void _f; void _m; void _t; void _p; void _g;
    this.emit(b.files.length === 1 ? b.body : { ...rest, files: b.files, count: b.files.length, memory_types: [...b.types] }, b.tag, b.at);
  }

  /** Send everything waiting now (shutdown, tests). */
  flushAll(): void { for (const k of [...this.open.keys()]) this.flush(k); }
}

/**
 * FileChanged comes from every session running in the folder where the file changed: one edit of a project's CLAUDE.md is
 * one row per session. Only the first is kept: a call with the same project, file and kind inside the window is a duplicate.
 */
export class FileChangeMerger {
  private readonly seen = new Map<string, number>();
  constructor(private readonly windowMs = 5000, private readonly now: () => number = Date.now) {}

  /** True the first time (keep the row), false for a duplicate inside the window. */
  first(project: string, filePath: string, kind: string): boolean {
    const t = this.now();
    for (const [k, at] of this.seen) if (t - at > this.windowMs) this.seen.delete(k);
    const key = `${project}\0${filePath}\0${kind}`;
    if (this.seen.has(key)) return false;
    if (this.seen.size >= 500) this.seen.delete(this.seen.keys().next().value as string);
    this.seen.set(key, t);
    return true;
  }
}
