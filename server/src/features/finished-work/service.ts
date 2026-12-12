import path from 'node:path';
import { profile } from '../../profile/index.js';
import type { Ctx } from '../../ctx.js';
import type { CwEvent } from '../../lib/events.js';
import { redactThenCut } from '../../lib/redactCut.js';
import { safeGitFor } from '../../lib/safeGit.js';
import type { SessionView } from '../../lib/state.js';
import { rowsOf } from '../../services/catchUp.js';
import { boxOfView } from '../../services/remote/sessionBox.js';
import { uncheckedSteps } from '../../services/upNext.js';
import { ownCopyAt } from '../own-copies/copies.js';
import { joinTurn, makesCard, MAX_OPEN_PER_PROJECT, turnFacts, type Around, type JobFacts } from './rules.js';
import { insertCard, joinable, openCount, updateJoined } from './store.js';

/**
 * Finished-work queue: listens for the end of a turn (a `stop` event) and, when the turn changed a file or made a commit, makes
 * a card or joins the session's open one. Reads only what CodeWorks already stores (catch-up's rows); asks Claude nothing.
 */

const ASKED_MAX = 600;
const REPLY_MAX = 800;

/**
 * Does a session belong in the queue? Not CodeWorks' own test sessions, not hidden ones, not sessions on other boxes, and not an
 * always-on assistant's desks (the profile's; the same filter as the Needs you list, minus its
 * "not ended": a finished job's session has usually ended).
 */
export function counts(v: SessionView, isHidden: (v: SessionView) => boolean = (x) => !!x.hidden): boolean {
  if (v.test || v.hidden || isHidden(v) || boxOfView(v)) return false;
  const p = profile();
  if (p.automaticFolders.some((f) => v.cwd === f || v.cwd.startsWith(`${f.replace(/\/+$/, '')}/`)) || (p.automaticSessionPrefix && (v.tmux ?? '').startsWith(p.automaticSessionPrefix))) return false;
  return true;
}

/** The project folder of a session: its own copy's project when it works in one, else the project the folder belongs to. */
export function projectPathOf(ctx: Ctx, v: SessionView): string {
  const copy = ownCopyAt(v.cwd);
  if (copy) return copy.project;
  try {
    const at = ctx.sessions.folderOf(v.cwd);
    if (at.kind === 'project' && at.project) return at.project.path;
  } catch { /* a folder that is not a project */ }
  return path.resolve(v.cwd);
}

/** The label a card shows: the session's tmux name, else its name, else its project. */
export const labelOf = (v: SessionView): string => (v.tmux ?? v.name ?? (v.project || v.id.slice(0, 8))).slice(0, 80);

const mask = (text: string, max: number): string => redactThenCut(text.replace(/\r/g, ''), max, { lineCut: 'ellipsis' }).text.trim();
const str = (x: unknown) => (typeof x === 'string' ? x : '');

/** The last prompt and the stop's own reply for a turn. */
function said(ctx: Ctx, e: CwEvent, since: number): { asked: string; reply: string } {
  const p = (e.payload && typeof e.payload === 'object' ? e.payload : {}) as Record<string, unknown>;
  const row = ctx.db.prepare("SELECT payload FROM events WHERE session_id = ? AND kind = 'prompt' AND id < ? AND ts > ? ORDER BY id DESC LIMIT 1").get(e.session_id, e.id, since) as { payload: string } | undefined;
  let asked = '';
  if (row) { try { const j = JSON.parse(row.payload) as Record<string, unknown>; asked = str(j.prompt); } catch { /* no prompt kept */ } }
  if (asked.startsWith('<task-notification>')) asked = '';
  return { asked: mask(asked, ASKED_MAX), reply: mask(str(p.last_assistant_message), REPLY_MAX) };
}

/** The end of the session's previous turn (the stop before this one), or when the session started. */
function turnStart(ctx: Ctx, e: CwEvent, v: SessionView): number {
  const row = ctx.db.prepare("SELECT ts FROM events WHERE session_id = ? AND kind = 'stop' AND id < ? ORDER BY id DESC LIMIT 1").get(e.session_id, e.id) as { ts: number } | undefined;
  return row ? row.ts : Math.min(v.startedAt, e.ts);
}

/** A turn ended: make or join a card if it changed something. Returns the card's id, or null. Never throws. */
export function foldStop(ctx: Ctx, e: CwEvent): number | null {
  try {
    if (e.kind !== 'stop' || e.host || !e.session_id || (e.agent && e.agent !== 'main')) return null;
    const v = ctx.sessions.get(e.session_id);
    if (!v || !counts(v, (x) => ctx.sessions.isHidden(x))) return null;
    const here = projectPathOf(ctx, v);
    let open = joinable(ctx.db, v.id);
    if (open && open.lastEvent >= e.id) return null;
    // A session that moved to another project (or another project's copy) starts a new card: a card's copy and project stay one pair.
    if (open && open.projectPath !== here) open = null;
    const since = turnStart(ctx, e, v);
    const skip = new Set(v.taskFile ? [v.taskFile] : []);
    const t = turnFacts(rowsOf(ctx, v.id, since, e.ts), v.cwd, skip);
    if (!makesCard(t)) return null;
    const words = said(ctx, e, since);
    const copy = ownCopyAt(v.cwd)?.path ?? null;
    if (open) {
      updateJoined(ctx.db, open.id, { facts: joinTurn(open.facts, t, words), lastAt: e.ts, lastEvent: e.id, label: labelOf(v), copy: copy ?? open.copy });
      ctx.bus.broadcast({ t: 'finished-work:changed' });
      return open.id;
    }
    const facts: JobFacts = joinTurn(null, t, words);
    const projectPath = here;
    // A project already holding the most cards that are not dealt with makes no more: deal with some first.
    if (openCount(ctx.db, projectPath) >= MAX_OPEN_PER_PROJECT) return null;
    const id = insertCard(ctx.db, { sessionId: v.id, project: v.project, projectPath, label: labelOf(v), copy, status: 'open', parkedUntil: null, firstAt: e.ts, lastAt: e.ts, lastEvent: e.id, facts, note: '', reviewedAt: null });
    ctx.bus.broadcast({ t: 'finished-work:changed' });
    return id;
  } catch { return null; }
}

/** Changed files not committed in a folder (CodeWorks' own .codeworks left out); null when git can't say. */
export async function uncommittedIn(dir: string): Promise<number | null> {
  try {
    const git = await safeGitFor(dir);
    if (!git) return null;
    const r = await git(['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignore-submodules']);
    if (r.code !== 0) return null;
    let n = 0;
    const parts = r.stdout.split('\0', 4000);
    for (let i = 0; i < parts.length; i++) {
      const e = parts[i];
      if (e.length < 4) continue;
      const p = e.slice(3, 4096);
      if (e[0] === 'R' || e[0] === 'C') i++;
      if (p === '.codeworks' || p.startsWith('.codeworks/')) continue;
      n++;
    }
    return n;
  } catch { return null; }
}

/** What is open around a job right now: the Error inbox's rows for its project and its checklist's open steps. */
export function aroundOf(ctx: Ctx, projectName: string, v: SessionView | undefined, uncommitted: number | null): Around {
  let openErrors = 0;
  try { openErrors = (ctx.db.prepare("SELECT COUNT(*) AS n FROM errors WHERE project = ? AND status = 'open'").get(projectName.slice(0, 80)) as { n: number }).n; } catch { /* no inbox table */ }
  let openSteps = 0;
  try { if (v) openSteps = uncheckedSteps(v); } catch { /* no checklist */ }
  return { openErrors, openSteps, uncommitted };
}

/** Starts listening; the function it returns stops it. */
export function startQueue(ctx: Ctx): () => void {
  // Off the ingest path: reading a turn's events never holds up the hook that reported the stop.
  const listener = (e: CwEvent) => { if (e.kind === 'stop') setImmediate(() => { foldStop(ctx, e); }); };
  ctx.bus.on('event', listener);
  return () => { ctx.bus.off('event', listener); };
}
