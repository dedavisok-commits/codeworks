import fs from 'node:fs';
import { redact } from '../../services/stepDetail.js';

/**
 * What a session's workflows and /goal look like from the places CodeWorks may read (steps 1 and 2). Only what
 * Anthropic documents is read here:
 *  - a Stop event's `background_tasks` (a workflow entry has an id, a status, a description and a name);
 *  - the `export const meta = { name, description }` line a saved workflow's .js file starts with (read as text, never run);
 *  - the `/goal <condition>` a person typed, which the session's log stores as a slash-command line.
 * Phases, each agent's status and tokens, and the goal checker's verdicts are in files whose shape is not documented; they are
 * not read (the web side says so). Every text that leaves is masked first, then cut.
 */

/** A status that says the job is over (the Stop list should hold only running ones; anything else is left out). */
const ENDED = /^(completed|complete|done|failed|killed|stopped|cancell?ed|error)$/i;

export const MAX_RUNS = 20;
export const MAX_NAME = 80;
export const MAX_DESC = 240;
export const MAX_GOAL = 600;

const obj = (v: unknown) => (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;

/** One short line of plain text: control characters gone, masked, cut. */
export function plainLine(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  const t = v.slice(0, max * 4).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const masked = redact(t).trim();
  return masked.length > max ? masked.slice(0, max - 1) + '…' : masked;
}

export interface RunNow { id: string; name: string; status: string; description: string }

/** The workflows a Stop event lists as running. Null when it carries no list at all (an older Claude Code, a box session). */
export function runsOf(payload: unknown): RunNow[] | null {
  const bg = obj(payload).background_tasks;
  if (!Array.isArray(bg)) return null;
  const out: RunNow[] = [];
  for (const raw of bg.slice(0, 500)) {
    const t = obj(raw);
    const id = typeof t.id === 'string' ? t.id.slice(0, 100) : '';
    const status = typeof t.status === 'string' ? t.status.slice(0, 40) : '';
    const type = typeof t.type === 'string' ? t.type.slice(0, 40) : '';
    if (!id || ENDED.test(status) || !/workflow/i.test(type)) continue;
    out.push({ id, name: plainLine(t.name, MAX_NAME), status: plainLine(status, 40), description: plainLine(t.description, MAX_DESC) });
    if (out.length >= MAX_RUNS) break;
  }
  return out;
}

/* ---------------- saved workflows ---------------- */

export interface SavedWorkflow { file: string; name: string; description: string }

/**
 * The name and description of the `export const meta = { ... }` line, read as text from the first few KB. Null when there is
 * none. The braces' text is walked in order: a quoted string is skipped whole, so a key written inside a value (a description
 * that says "name: x") is never taken for the key itself.
 */
export function metaOf(file: string, text: string): SavedWorkflow | null {
  const head = text.slice(0, 4096);
  const m = /export\s+const\s+meta\s*=\s*\{/.exec(head);
  if (!m) return null;
  const body = head.slice(m.index + m[0].length);
  const found: Record<string, string> = {};
  let i = 0;
  let key = '';
  let steps = 0;
  const quoted = (q: string): string | null => {
    let out = '';
    for (i++; i < body.length && steps++ < 20_000; i++) {
      const c = body[i];
      if (c === '\\') { out += body[i + 1] ?? ''; i++; continue; }
      if (c === q) { i++; return out.slice(0, 1000); }
      if (c === '\n' && q !== '`') return null;
      out += c;
    }
    return null;
  };
  while (i < body.length && steps++ < 20_000) {
    const c = body[i];
    if (c === '}') break;
    if (c === "'" || c === '"' || c === '`') {
      const v = quoted(c);
      if (v === null) break;
      if (key && !(key in found)) found[key] = v;
      key = '';
      continue;
    }
    const id = /^[A-Za-z_$][\w$]{0,40}/.exec(body.slice(i, i + 42));
    if (id) {
      i += id[0].length;
      const after = /^\s*:/.exec(body.slice(i, i + 20));
      key = after && (id[0] === 'name' || id[0] === 'description') ? id[0] : '';
      if (after) i += after[0].length;
      continue;
    }
    i++;
  }
  return { file, name: plainLine(found.name, MAX_NAME), description: plainLine(found.description, MAX_DESC) };
}

/* ---------------- the goal ---------------- */

export interface Goal { condition: string; setAt: number | null }
export interface GoalRead {
  /** The goal set last and not cleared since, or null. */
  goal: Goal | null;
  /** How much of the log's end was read, and whether the log is longer (a goal set before it can't be seen). */
  readBytes: number;
  more: boolean;
}

const TAIL_BYTES = 2 * 1024 * 1024;
const MAX_LINE = 1024 * 1024;

/** The text of a user line in a session log, or ''. */
function userText(rec: Record<string, unknown>): string {
  if (rec.type !== 'user' || rec.isSidechain === true) return '';
  const c = obj(rec.message).content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map(obj).filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text as string).join('\n');
  return '';
}

/**
 * The last /goal in the end of a session log (the slash command is stored as <command-name>/goal</command-name> with
 * <command-args>…</command-args>). `/goal clear` ends it; `/goal` alone only asks for the status and changes nothing.
 * The log is read from the end, at most 2 MB, one line at a time; a line over 1 MB is skipped.
 */
const goalCache = new Map<string, { ino: number; size: number; mtimeMs: number; out: GoalRead }>();
const GOAL_CACHE_MAX = 100;

export function readGoal(file: string): GoalRead | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return null;
    // The panel asks every few seconds and a log only changes when it is written: read again only when it changed.
    const hit = goalCache.get(file);
    if (hit && hit.ino === st.ino && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.out;
    const len = Math.min(st.size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    const lines = buf.toString('utf8').split('\n');
    const more = st.size > len;
    if (more) lines.shift(); // the first line is cut
    let goal: Goal | null = null;
    for (const l of lines) {
      if (l.length > MAX_LINE || !l.includes('/goal')) continue;
      let rec: Record<string, unknown>;
      try { rec = obj(JSON.parse(l)); } catch { continue; }
      const text = userText(rec);
      if (!text || text.length > 400_000) continue;
      const name = /^\s*<command-name>\/goal<\/command-name>/.exec(text);
      if (!name) continue;
      // Between the first opening and the last closing tag: the condition may hold "<" and be long (it is cut after).
      const from = text.indexOf('<command-args>');
      const to = text.lastIndexOf('</command-args>');
      const args = from >= 0 && to > from ? text.slice(from + '<command-args>'.length, to).trim() : '';
      if (!args) continue; // /goal alone shows the status
      if (/^clear$/i.test(args)) { goal = null; continue; }
      const at = typeof rec.timestamp === 'string' ? Date.parse(rec.timestamp) : NaN;
      goal = { condition: plainLine(args, MAX_GOAL), setAt: Number.isFinite(at) ? at : null };
    }
    const out: GoalRead = { goal, readBytes: len, more };
    goalCache.delete(file);
    goalCache.set(file, { ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, out });
    while (goalCache.size > GOAL_CACHE_MAX) goalCache.delete(goalCache.keys().next().value as string);
    return out;
  } catch { return null; } finally { if (fd !== null) try { fs.closeSync(fd); } catch { /* closed */ } }
}
