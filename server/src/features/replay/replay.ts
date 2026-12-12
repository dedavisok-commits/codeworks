import fs from 'node:fs';
import type { Ctx } from '../../ctx.js';
import { featureOn } from '../loader.js';
import { maskMessages } from '../../lib/maskedSession.js';
import { boxOfSession } from '../../services/remote/boxOfSession.js';
import { scanRootsOf } from '../../services/projects.js';
import { restorePoints, type ListedPoint, type SamePrompt } from '../../services/restorePoints.js';
import { restoreKeepMs } from '../../lib/retention.js';
import { projectFolderOf } from '../../services/sessions.js';
import { historyIndex, transcriptFor } from '../../services/transcripts.js';
import { launchFolder } from '../../services/bridgeCaller.js';
import { isCommand, matchPoints } from '../rewind/rail.js';
import { journalProject } from '../work-journal/service.js';
import { sessionEntries } from '../work-journal/store.js';

/**
 * Session replay: one session as a list of moments ("ticks") a person can scrub through, at no token cost: each
 * of the owner's messages, each of Claude's replies and each of its steps, in order. Built on request from Claude Code's
 * own log of the session, read through the shared masking (lib/maskedSession.ts maskMessages: every text, notice and step
 * label masked), with the copy of the project's files CodeWorks kept just before each message (restore points, matched as
 * the Rewind rail matches them: features/rewind/rail.ts). When the log is gone, it falls back on the work journal's saved
 * moments for the session (features/work-journal/store.ts), which were masked when they were kept. Nothing is stored.
 *
 * Every tick says what exists for it, and the top says what the replay is built from, so a gap is never silent.
 */

/** The most ticks one replay holds (the newest are kept; the replay says so). */
export const MAX_TICKS = 3000;
/** Messages read from the log (its newest). */
const MESSAGES = 2000;
/** The most of one message's or reply's text a tick carries (whole lines, masked first). */
const TEXT_MAX = 4000;

export type TickKind = 'message' | 'reply' | 'step' | 'note';
export type FilesState = 'kept' | 'gone' | 'none' | 'off' | 'elsewhere' | 'unread';
export interface Tick {
  i: number;
  kind: TickKind;
  at: number;
  /** One masked line. */
  label: string;
  /** A message or reply: its masked text. */
  text?: string;
  /** A step: its tool call's id in the log (its detail is asked for by it) and the tool's name. */
  tool?: string;
  name?: string;
  failed?: boolean;
  /** One of the owner's messages: what is there of the project's files just before it. */
  files?: FilesState;
  /** The restore point holding them (files 'kept'), and how many files differ from now. */
  point?: string;
  changed?: number | null;
  /** Files 'none' because the message's copy was skipped: why (the store was full, too much changed). */
  skipped?: string;
}
export interface Replay {
  session: string;
  /** Where the ticks come from: Claude Code's log, the work journal's saved moments, or nothing found. */
  source: 'log' | 'journal' | 'none';
  /** The project folder the files are in (null: none CodeWorks keeps copies of). */
  folder: string | null;
  /** Plain sentences for the top: what it is built from and what is missing. */
  notes: string[];
  ticks: Tick[];
  /** Ticks left out at the start (over MAX_TICKS), and messages the log has before the ones read. */
  droppedTicks: number;
  keepMs: number;
}

const oneLine = (s: string, max = 200) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };
function wholeLines(text: string, max = TEXT_MAX): string {
  if (text.length <= max) return text;
  const out: string[] = [];
  let used = 0;
  for (const l of text.split('\n')) { if (used + l.length + 1 > max) break; out.push(l); used += l.length + 1; }
  return `${out.join('\n')}\n[… the rest is left out here]`;
}

/** The folder a log names first (the `cwd` of its first lines that have one), reading at most its first 256 KB. */
export function firstCwdOf(file: string): string {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const buf = Buffer.alloc(256 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    for (const l of buf.subarray(0, n).toString('utf8').split('\n').slice(0, 200)) {
      try { const c = (JSON.parse(l) as { cwd?: unknown }).cwd; if (typeof c === 'string' && c.startsWith('/')) return c; } catch { /* a half line or not JSON */ }
    }
  } catch { /* gone or a link */ } finally { if (fd !== undefined) fs.closeSync(fd); }
  return '';
}

/** Folders found from logs, by session (a log's first folder doesn't change). */
const cwds = new WeakMap<Ctx, Map<string, string>>();
const CWDS_KEPT = 2000;

/** The first folder a session's log names (read once, then kept per session). */
function logFirstCwd(ctx: Ctx, id: string): string {
  let by = cwds.get(ctx);
  if (!by) { by = new Map(); cwds.set(ctx, by); }
  const had = by.get(id);
  if (had !== undefined) return had;
  const file = transcriptFor(ctx, id);
  const c = file ? firstCwdOf(file) : '';
  if (by.size >= CWDS_KEPT) by.clear();
  by.set(id, c);
  return c;
}

/**
 * The folder a session worked in, for its files: the live session's (where CodeWorks started it, else where it is), else the
 * log index's (`logCwd`), else the first folder its log names. '' when none is known. Empty answers never stop the fallbacks.
 */
export function sessionCwd(ctx: Ctx, id: string, logCwd = ''): string {
  const v = ctx.sessions.get(id);
  return (v ? launchFolder(v) || v.cwd || '' : '') || logCwd || logFirstCwd(ctx, id);
}

/** The project folder whose restore points hold a session's files (by its folder), or null. */
export function replayFolder(ctx: Ctx, cwd: string): string | null {
  if (!cwd) return null;
  return projectFolderOf(cwd, scanRootsOf(ctx.settings.get()))?.path ?? null;
}

/** This session's restore points, newest first, or none (with why). */
async function pointsOf(ctx: Ctx, folder: string | null): Promise<{ points: ListedPoint[]; same?: SamePrompt[]; enabled: boolean; refused?: string; error?: string }> {
  if (!folder) return { points: [], enabled: false };
  try {
    const l = await restorePoints(ctx).list(folder);
    return { points: l.points, enabled: l.enabled, ...(l.same ? { same: l.same } : {}), ...(l.refused ? { refused: l.refused } : {}) };
  } catch (e) { return { points: [], enabled: false, error: (e as Error).message }; }
}

/** The replay of one session, by its id (a uuid the caller checked). */
export async function buildReplay(ctx: Ctx, id: string, now = Date.now()): Promise<Replay | null> {
  const box = boxOfSession(ctx, id);
  const d = await historyIndex(ctx).detail(id, MESSAGES);
  const cwd = sessionCwd(ctx, id, d?.session.cwd || '');
  const folder = box ? null : replayFolder(ctx, cwd);
  const r: Replay = { session: id, source: 'none', folder, notes: [], ticks: [], droppedTicks: 0, keepMs: restoreKeepMs() };
  const ticks: Omit<Tick, 'i'>[] = [];

  if (d) {
    r.source = 'log';
    r.notes.push(`Built from Claude Code's own log of this session (Claude Code deletes old logs, after 30 days unless set otherwise) and, for the files, from CodeWorks' copies taken just before each message (kept ${Math.round(r.keepMs / 3600_000)} hours). Nothing is run, and no usage is spent.`);
    r.notes.push("A command's effect on files shows only where a copy of the files exists: edits made with Claude's own editing tools show as edits; changes made by shell commands don't.");
    if (d.total > d.messages.length) r.notes.push(`This session's log is long: its first ${d.total - d.messages.length} messages are left out here.`);
    const msgs = maskMessages(d.messages, true);
    // The owner's messages, without slash commands, paired with their copies the way the Rewind rail pairs them.
    const own = msgs.map((m, k) => ({ m, k })).filter(({ m, k }) => m.role === 'user' && m.text.trim() && !isCommand(d.messages[k].text));
    const pts = await pointsOf(ctx, folder);
    if (box) r.notes.push('This session ran on another computer: CodeWorks keeps no copies of its files here, so its replay shows messages and steps only.');
    else if (!folder) r.notes.push("This session isn't in a project folder, so CodeWorks keeps no copies of its files.");
    else if (pts.error) r.notes.push(`CodeWorks couldn't read this project's copies of its files (${pts.error}), so none are shown.`);
    else if (pts.refused) r.notes.push(`CodeWorks can't keep copies of this project's files: ${pts.refused}`);
    else if (!pts.enabled) r.notes.push('Restore points are off for this project, so there are no copies of its files to show.');
    // Matching uses the unmasked text, as the points keep it; only masked text leaves.
    const byOwn = matchPoints(own.map(({ k }) => ({ ts: d.messages[k].ts, text: d.messages[k].text })), pts.points, id, pts.same);
    const pointOfMsg = new Map<number, ListedPoint>();
    own.forEach(({ k }, j) => { const p = byOwn.get(j); if (p) pointOfMsg.set(k, p); });
    const ownSet = new Set(own.map(({ k }) => k));
    msgs.forEach((m, k) => {
      if (m.role === 'user') {
        if (!ownSet.has(k)) return;
        const p = pointOfMsg.get(k);
        // Gone (older than copies are kept) is said whether or not restore points were on then: either way there is no copy.
        const skipped = p?.skipped;
        const files: FilesState = box || !folder || pts.refused ? 'elsewhere' : pts.error ? 'unread' : p && !skipped ? 'kept' : now - m.ts > r.keepMs ? 'gone' : pts.enabled ? 'none' : 'off';
        const text = m.text;
        ticks.push({ kind: 'message', at: m.ts, label: oneLine(text), text: wholeLines(text), files, ...(files === 'kept' && p ? { point: p.id, changed: p.changed } : {}), ...(files === 'none' && skipped ? { skipped: oneLine(skipped, 600) } : {}) });
      } else if (m.role === 'assistant') {
        const text = m.text;
        if (m.text.trim()) ticks.push({ kind: 'reply', at: m.ts, label: oneLine(text), text: wholeLines(text) });
        for (const t of m.tools) ticks.push({ kind: 'step', at: m.ts, label: oneLine(t.summary), name: t.name, ...(t.id ? { tool: t.id } : {}), ...(t.failed ? { failed: true } : {}) });
      }
    });
  } else {
    // The log is gone: the work journal's saved moments, while the journal is on, and only lines of a project the journal's own
    // routes would answer for (the same gate: service.ts journalProject: a project folder).
    const all = featureOn('work-journal') ? ((): ReturnType<typeof sessionEntries> => { try { return sessionEntries(ctx.db, id, MAX_TICKS); } catch { return []; } })() : [];
    const ok = new Map<string, boolean>();
    const lines = all.filter((e) => { if (!ok.has(e.project)) ok.set(e.project, journalProject(ctx, e.project) === e.project); return ok.get(e.project); });
    if (lines.length) {
      r.source = 'journal';
      r.notes.push("Claude Code's log of this session is gone, so this replay is built from the work journal's saved lines: your messages, Claude's replies and its steps as one-line labels. Steps can't be opened and files can't be shown.");
      for (const e of lines) {
        const kind: TickKind = e.kind === 'prompt' ? 'message' : e.kind === 'reply' ? 'reply' : e.kind === 'step' ? 'step' : 'note';
        const text = e.text;
        // No files state: a journal replay never shows files (the note above says so), whatever the moment's age.
        ticks.push({ kind, at: e.ts, label: oneLine(text), ...(kind === 'message' || kind === 'reply' ? { text } : {}) });
      }
    } else {
      r.notes.push(all.length
        ? "CodeWorks can't find this session's log (Claude Code deletes old ones), and the work journal's lines for it are of a folder the journal no longer follows, so there is nothing to replay."
        : "CodeWorks can't find this session's log (Claude Code deletes old ones) and the work journal has nothing for it, so there is nothing to replay.");
    }
  }
  if (ticks.length > MAX_TICKS) {
    r.droppedTicks = ticks.length - MAX_TICKS;
    r.notes.push(`This replay holds the newest ${MAX_TICKS} moments; ${r.droppedTicks} earlier ones are left out.`);
  }
  r.ticks = ticks.slice(-MAX_TICKS).map((t, i) => ({ i, ...t }));
  return r;
}
