import type { Ctx } from '../../ctx.js';
import type { SessionView } from '../../lib/state.js';
import { readMaskedSession } from '../../lib/maskedSession.js';
import { safeGitFor } from '../../lib/safeGit.js';
import { EDIT_TOOLS, commitsFrom, errorsFrom, filesFrom, type CatchRow } from '../../lib/catchUp.js';
import fs from 'node:fs';
import path from 'node:path';
import { profile } from '../../profile/index.js';
import { touchesSecret } from '../../services/stepDetail.js';
import { isCommand } from '../rewind/rail.js';
import { replayFolder, sessionCwd } from '../replay/replay.js';
import { dropCutLine, isCodeworksPrompt, stepLabel, HIDDEN_STEP } from '../work-journal/record.js';
import { journalProject } from '../work-journal/service.js';
import type { Pieces } from './page.js';

/**
 * What the office-hours page is built from, for one session CodeWorks runs, at no token cost: the student's last prompts from
 * the session's own log through the shared masked reader (lib/maskedSession.ts), or from CodeWorks' own event log when the log
 * is gone (prompts CodeWorks typed itself left out); the errors still open, the files changed and the commits, read from the
 * event log with the catch-up card's own rules (lib/catchUp.ts errorsFrom, filesFrom, commitsFrom: an error fixed later
 * doesn't count as open); the commands Claude ran, as the work journal labels them (a step that touched a key file is
 * withheld); and the branch and how many files differ from the last commit (through lib/safeGit.ts: nothing the project names
 * is run). Everything is masked again when the page is built (page.ts).
 */

/** How far back the page looks: a week, or since the session started if that is later. */
export const WINDOW_MS = 7 * 86_400_000;
const PROMPTS = 5;
const TRIED = 15;
/** Gathered pieces are kept this long per session, so typing and ticking only rebuild the page (tests change it). */
export const piecesKept = { ms: 30_000 };
export const HIDDEN_FILE = 'A file that can hold keys or passwords (hidden)';

const str = (v: unknown) => (typeof v === 'string' ? v : '');
/** A stored event's payload as an object, or null when it isn't JSON. */
const payloadOf = (text: string): Record<string, unknown> | null => { try { const v = JSON.parse(text) as unknown; return v && typeof v === 'object' ? v as Record<string, unknown> : null; } catch { return null; } };

/** The last prompts from CodeWorks' own event log (when Claude Code's log of the session is gone). Masked again in page.ts. */
function promptsFromEvents(ctx: Ctx, id: string, since: number): Array<{ at: number; text: string }> {
  const rows = ctx.db.prepare("SELECT ts, payload FROM events WHERE session_id = ? AND kind = 'prompt' AND ts >= ? ORDER BY id DESC LIMIT 50").all(id, since) as Array<{ ts: number; payload: string }>;
  const out: Array<{ at: number; text: string }> = [];
  for (const r of rows) {
    const p = payloadOf(r.payload);
    if (!p) continue;
    const t = dropCutLine(str(p.prompt));
    if (!t.trim() || t.startsWith('<task-notification>') || isCommand(t) || isCodeworksPrompt(t)) continue;
    out.push({ at: r.ts, text: t });
    if (out.length >= PROMPTS) break;
  }
  return out.reverse();
}

/** The commands Claude ran (Bash steps, its own and its helpers'), newest last, as one-line labels. */
function commandsTried(ctx: Ctx, id: string, since: number): string[] {
  const rows = ctx.db.prepare(`SELECT kind, payload FROM events WHERE session_id = ? AND kind IN ('post_tool_use', 'tool_failure') AND ts >= ?
    AND json_valid(payload) AND json_extract(payload, '$.tool_name') = 'Bash' ORDER BY id DESC LIMIT ?`).all(id, since, TRIED * 3) as Array<{ kind: string; payload: string }>;
  const out: string[] = [];
  for (const r of rows) {
    const p = payloadOf(r.payload);
    if (!p) continue;
    const input = (p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {}) as Record<string, unknown>;
    const label = stepLabel('Bash', input, str(p.cwd));
    const line = label === HIDDEN_STEP ? label : `${label}${r.kind === 'tool_failure' ? ' (failed)' : ''}`;
    if (out[out.length - 1] !== line) out.push(line);
    if (out.length >= TRIED) break;
  }
  return out.reverse();
}

/** The branch and how many files differ from the last commit, or null when the project isn't a git repository. */
async function gitState(project: string): Promise<Pieces['git']> {
  const git = await safeGitFor(project);
  if (!git) return null;
  // Only the project's own repository: a project inside a bigger repository (whose top is above it) has no git part.
  const real = (p: string): string => { try { return p ? fs.realpathSync(p) : ''; } catch { return ''; } };
  const top = real((await git(['rev-parse', '--show-toplevel'])).stdout.trim());
  if (!top || top !== real(project)) return null;
  const r = await git(['status', '--porcelain=v1', '-b', '--ignore-submodules', '--untracked-files=normal']);
  if (r.code !== 0) return null;
  const lines = r.stdout.split('\n').filter(Boolean);
  const head = lines[0]?.startsWith('## ') ? lines[0].slice(3) : '';
  const branch = head ? (head.startsWith('No commits yet on ') ? head.slice(18) : head.split('...')[0].replace(/^HEAD \(no branch\)$/, 'HEAD (no branch)')) : null;
  return { branch, changed: lines.filter((l) => !l.startsWith('## ')).length };
}

/** Is this session one the page may be made for? Null when it may; otherwise why not, in plain words. */
export function sessionProblem(ctx: Ctx, v: SessionView): string | null {
  if (v.host) return 'The office-hours packet isn\'t available for sessions on other boxes yet.';
  // As the work journal's recorder leaves them out: sessions hidden from the lists, and automatic ones nobody types in.
  if (v.hidden || ctx.sessions.isHidden(v)) return "The office-hours packet isn't made for a hidden session.";
  const prefix = profile().automaticSessionPrefix;
  if (prefix && (ctx.sessions.nameOf(v.id) ?? v.name ?? '').startsWith(prefix)) return "The office-hours packet isn't made for an automatic session.";
  const cwd = sessionCwd(ctx, v.id);
  const folder = replayFolder(ctx, cwd);
  if (!folder || journalProject(ctx, folder) !== folder) return "This session isn't in a project folder CodeWorks can make a packet for.";
  return null;
}

/** A file path for the page: in the project (relative), never outside it; a key file's name hidden. Null: leave it out. */
function filePath(folder: string, cwd: string, p: string): string | null {
  const abs = path.isAbsolute(p) ? path.normalize(p) : path.resolve(cwd || folder, p);
  if (abs !== folder && !abs.startsWith(folder + path.sep)) return null;
  const rel = path.relative(folder, abs);
  return touchesSecret(rel) || touchesSecret(abs) ? HIDDEN_FILE : rel;
}

const kept = new WeakMap<Ctx, Map<string, { at: number; pieces: Promise<Pieces> }>>();

/**
 * The pieces for a session, gathered at most every piecesKept.ms (the dialog asks again on every change of the words or
 * ticks). The gathering under way is kept too, so asks that come while it runs share it.
 */
export function gatherPieces(ctx: Ctx, v: SessionView, now = Date.now()): Promise<Pieces> {
  let by = kept.get(ctx);
  if (!by) { by = new Map(); kept.set(ctx, by); }
  const had = by.get(v.id);
  if (had && now - had.at < piecesKept.ms) return had.pieces;
  const pieces = gatherNow(ctx, v, now);
  if (by.size > 200) by.clear();
  const entry = { at: now, pieces };
  by.set(v.id, entry);
  // A failed gathering isn't kept: the next ask tries again.
  pieces.catch(() => { if (by.get(v.id) === entry) by.delete(v.id); });
  return pieces;
}

/** Events read for the errors, files and commits at most (the newest); a busy week of one session can come near 17,000. */
const MAX_ROWS = 20_000;
/** The tools whose steps the rules read: edits for the files, Bash for the errors and commits (a Read's output is never loaded). */
const TOOLS_READ = ['Bash', ...EDIT_TOOLS].map((x) => `'${x}'`).join(', ');

/**
 * At most `max` characters, at a line's end (a half line goes whole). `firstLine`: a text with no line break in reach keeps its
 * first `max` characters (an error's one long line: the error's message shows only its first 300, far before this cut).
 */
const wholeLines = (t: string, max: number, firstLine = false) => {
  if (t.length <= max) return t;
  const i = t.lastIndexOf('\n', max);
  return i > 0 ? t.slice(0, i) : firstLine ? t.slice(0, max) : '';
};

/** The window's events as the catch-up card's rows, each field cut as the catch-up card's own reading cuts it. */
export function eventRows(ctx: Ctx, id: string, since: number, until: number): CatchRow[] {
  const rows = (ctx.db.prepare(`SELECT ts, agent, kind, summary, payload FROM events WHERE session_id = ? AND ts >= ? AND ts <= ?
    AND kind IN ('tool_failure', 'stop_failure', 'cw_session_failed', 'post_tool_use') AND json_valid(payload)
    AND (kind <> 'post_tool_use' OR json_extract(payload, '$.tool_name') IN (${TOOLS_READ}))
    ORDER BY id DESC LIMIT ?`).all(id, since, until, MAX_ROWS) as Array<{ ts: number; agent: string; kind: string; summary: string; payload: string }>).reverse();
  return rows.map((r) => {
    const p = payloadOf(r.payload) ?? {};
    const input = (p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {}) as Record<string, unknown>;
    const res = (p.tool_response && typeof p.tool_response === 'object' ? p.tool_response : {}) as Record<string, unknown>;
    const tool = str(p.tool_name);
    const command = str(input.command);
    // Cut as the catch-up card's own reading cuts them (services/catchUp.ts), so the shared parsers never run over a huge field.
    return {
      ts: r.ts, agent: r.agent, kind: r.kind, summary: r.summary, tool,
      file: str(input.file_path) || str(input.notebook_path), command: tool === 'Bash' ? command.slice(0, 2000) : '',
      // A field the event store itself cut (its "…[truncated N chars]" mark) loses its half line first: it could hold half a name.
      stdout: r.kind === 'post_tool_use' && tool === 'Bash' && command.includes('git') ? wholeLines(dropCutLine(str(res.stdout)), 20_000) : '',
      error: r.kind === 'tool_failure' ? wholeLines(dropCutLine(str(p.error)), 4000, true) : '',
      interrupt: p.is_interrupt === true,
    };
  });
}

async function gatherNow(ctx: Ctx, v: SessionView, now: number): Promise<Pieces> {
  const cwd = sessionCwd(ctx, v.id);
  const folder = replayFolder(ctx, cwd) as string;
  const since = Math.max(v.startedAt || 0, now - WINDOW_MS);
  const s = await readMaskedSession(ctx, v.id, { limit: 400 });
  const prompts = s
    ? s.messages.filter((m) => m.role === 'user' && m.ts >= since && m.text.trim() && !isCommand(m.text) && !m.text.startsWith('<task-notification>') && !isCodeworksPrompt(m.text)).slice(-PROMPTS).map((m) => ({ at: m.ts, text: m.text }))
    : promptsFromEvents(ctx, v.id, since);
  // Errors, files and commits by the catch-up card's own rules.
  const rows = eventRows(ctx, v.id, since, now);
  const skip = new Set(v.taskFile ? [v.taskFile] : []);
  const git = await gitState(folder);
  return {
    project: folder.split('/').pop() || folder,
    prompts: prompts.map((x) => ({ at: x.at, text: x.text })),
    errors: errorsFrom(rows, v.cwd).filter((e) => !e.passedLater).map((e) => ({ kind: e.kind, message: e.message, count: e.count, at: e.at })),
    tried: commandsTried(ctx, v.id, since),
    files: filesFrom(rows, v.cwd, skip).files.flatMap((f) => { const p = filePath(folder, v.cwd, f.path); return p === null ? [] : [{ path: p, edits: f.edits }]; }),
    commits: commitsFrom(rows).map((c) => ({ hash: c.hash, message: c.message })),
    git: git ? { branch: git.branch, changed: git.changed } : null,
    since,
    until: now,
  };
}
