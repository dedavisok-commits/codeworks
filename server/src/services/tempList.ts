import path from 'node:path';
import type { Ctx } from '../ctx.js';
import type { SessionView } from '../lib/state.js';
import { launchFolder } from './bridgeCaller.js';
import { scanRootsOf } from './projects.js';
import { boxOfView } from './remote/sessionBox.js';
import { projectFolderOf } from './sessions.js';
import { ENDED_DAYS, cleanName, handsOffOf, slugOf, tempSpace, type Attribution, type TempPattern, type TempSession, type TempState } from './tempSpace.js';
import { handoffHold, turnFailed, upNext, type Hold, type UpNextJob } from './upNext.js';

/**
 * The Temp space list: every session folder of the last measurement across all projects, biggest first, with whether its session
 * is running, idle or ended and who can be asked to clean it up. The Temp gauge's and the top bar's popups show it
 * (web/src/win/parts/TempSpace.tsx); its Clean up button sends the Temp cleanup request to a session without opening it.
 *
 * Reads on demand, worked out at each look (a session's state is newer than the last walk). What it decides here, on the
 * server, so no window can get round it:
 *  - Hands off: desks and CodeWorks' own test sessions (handsOffOf) show in the list and are never sent anything.
 *  - An ended session can't be told anything: its row offers its project's running session.
 *
 * The request goes through Up next (services/upNext.ts), the queue that types into a session by itself, conservatively: it
 * waits its turn (never over a question, never while Claude works, never into half-typed text, never within a minute
 * of typing there), which Temp cleanup's own instant Send can't promise for a session nobody is looking at. It is marked
 * `tempCleanup`, so it doesn't wait for the step checklist as well. The words are made in the window from this session's
 * own measurement (web tempCleanupPrompt, which keeps every file name quoted as data); this only checks whom they go to.
 * Those words are as old as the press, so the check runs again just before they are typed (tempCleanupVeto): a request
 * that has waited too long, or whose session or named folders have changed since, is dropped rather than sent.
 */

export type TempRowState = 'running' | 'idle' | 'ended' | 'unsure';
/** `open`: sent, and the turn it started hasn't been seen to end (for an hour at most). */
export interface TempRequest { state: 'waiting' | 'sent' | 'failed'; at: number; hold?: Hold | null; open?: true }
export interface TempRow {
  id: string; slug: string; folder: string;
  project: string | null; projectName: string | null;
  bytes: number; files: number; newest: number;
  /** Ended only on positive evidence (TempSpace.endedTest); 'unsure': CodeWorks doesn't know it and a Claude Code runs in its folder. */
  state: TempRowState;
  /** What a live session is at, past running or idle. */
  doing?: 'working' | 'asking' | 'failed';
  /** What CodeWorks calls the session, when it has a name. */
  name?: string;
  hidden?: true;
  handsOff?: 'desk' | 'test';
  /** This session itself can take the request. */
  can: boolean;
  /**
   * An ended session's project's running session: it takes the request instead. `removable`: its request may name this
   * folder for removal (it is unchanged for ENDED_DAYS); else `inDays`: how many days until it is.
   */
  instead?: { id: string; name: string; removable: boolean; inDays?: number; request?: TempRequest };
  /** Why neither it nor another session can take the request. */
  why?: string;
  /** The last request this list sent the session. */
  request?: TempRequest;
}
export interface TempList {
  at: number;
  rows: TempRow[];
  /** Loose name patterns whose name shows a project: "likely" is all that can be said. */
  likely: Array<{ pattern: string; project: string }>;
  /** Sessions on other boxes: not measured. */
  boxes: number;
  /**
   * Always zero: the off-limits places this once counted are gone (2026-12-05). Sent only so a browser tab still running the
   * Temp space list from before that deploy (it reads offLimits.count unguarded) keeps working until it reloads; drop it
   * in a later release.
   */
  offLimits: { count: 0; bytes: 0 };
}

export const TEMP_CLEANUP_START = 'CodeWorks › Temp cleanup (';
const DAY = 86_400_000;
/** A request that has waited longer than this is dropped: its sizes, and the folders it names, are too old to act on. */
export const TEMP_REQUEST_DAYS = 1;
const OPEN_MS = 3_600_000;

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** Project names too common to say anything when they turn up in a temp file's name. */
const TOO_COMMON = new Set(['tmp', 'temp', 'test', 'tests', 'testing', 'data', 'app', 'apps', 'src', 'web', 'www', 'dev', 'cache', 'build', 'dist', 'log', 'logs', 'home', 'work', 'node', 'server', 'client', 'demo']);

/**
 * The project a loose name pattern most likely came from: only when the name itself holds a project's name as a whole
 * word (between punctuation, or at the start or end), and only one project fits: the longest name wins ("my-app-api-…"
 * is my-app-api's, not my-app's), and two of that length are no answer. The name is all it goes on: any program can pick
 * a name, so the window says "likely" and nothing else is built on it.
 */
export function likelyProject(pattern: string, projects: ReadonlyArray<{ name: string; path: string }>): { name: string; path: string } | null {
  const word = (w: string) => {
    const x = w.toLowerCase();
    if (x.length < 3 || TOO_COMMON.has(x)) return false;
    const t = pattern.toLowerCase();
    for (let i = t.indexOf(x); i >= 0; i = t.indexOf(x, i + 1)) {
      const before = t[i - 1], after = t[i + x.length];
      if ((before === undefined || !/[a-z0-9]/.test(before)) && (after === undefined || !/[a-z0-9]/.test(after))) return true;
    }
    return false;
  };
  const hits = projects.flatMap((p) => [p.name, path.basename(p.path)].filter(word).map((w) => ({ p, len: w.length })));
  const longest = Math.max(0, ...hits.map((h) => h.len));
  const top = [...new Set(hits.filter((h) => h.len === longest).map((h) => h.p))];
  return top.length === 1 ? top[0] : null;
}

export interface TempListDeps {
  now: number;
  views: readonly SessionView[];
  view(id: string): SessionView | undefined;
  /** The project folder a session was started in, or null. */
  projectOf(v: SessionView): string | null;
  projects: Attribution['projects'];
  ended(x: Pick<TempSession, 'id' | 'slug'>): boolean;
  /** Whether the session has an Up next list (CodeWorks started it, with a step checklist). */
  hasList(v: SessionView): boolean;
  /** Its Claude exited (status 'failed' also covers a turn that ended with an error in a Claude still at its prompt). */
  crashed(v: SessionView): boolean;
  nameOf(id: string): string | undefined;
  /** The last request this list sent it. */
  requestOf(v: SessionView): TempRequest | undefined;
}

const HANDS_OFF = { desk: 'Hands off: this session runs by itself, and nothing is ever sent to it.', test: "Hands off: one of CodeWorks' own test sessions." } as const;

const nameFor = (v: SessionView | undefined, d: Pick<TempListDeps, 'nameOf'>, id: string) => v?.name || v?.tmux || d.nameOf(id) || undefined;

/** Why this running session can't take the request (it may still be listed), or null when it can. Ended is said by the callers. */
function refusalOf(v: SessionView, d: Pick<TempListDeps, 'projectOf' | 'hasList' | 'nameOf' | 'crashed' | 'now'>): string | null {
  const off = handsOffOf(v, v.id, slugOf(v.cwd), { nameOf: d.nameOf });
  if (off) return HANDS_OFF[off];
  const box = boxOfView(v);
  if (box) return 'Temp space is measured on this box only, and this session runs on another.';
  if (d.crashed(v)) return 'Its Claude has stopped, so it can\'t be told anything. Resume it first.';
  if (!d.projectOf(v)) return "Temp cleanup works only for a session in a project: it asks Claude about that project's tests and temp files, and this session's folder isn't in one.";
  if (!v.tmux || !d.hasList(v)) return "CodeWorks didn't start this session, so it has no way to pass it the request.";
  if (handoffHold(v.handoff, d.now) === 'continued') return "It handed off: its work carries on in a new session, so ask that one.";
  return null;
}

/** The whole list, from the last measurement and the sessions as they are now. */
export function buildTempList(state: Pick<TempState, 'sessions' | 'base' | 'loose'>, d: TempListDeps): TempList {
  const rows: TempRow[] = [];
  // Who takes an ended session's request: its project's most recently active running session that can take one, never a hidden one.
  const taker = new Map<string, SessionView>();
  for (const v of [...d.views].sort((a, b) => b.lastEventAt - a.lastEventAt)) {
    const p = d.projectOf(v);
    if (!p || taker.has(p) || v.status === 'done' || v.hidden || refusalOf(v, d)) continue;
    taker.set(p, v);
  }
  for (const x of state.sessions) {
    // A folder name only counts as a session's by that session's own id (a lookup takes pane names too).
    const got = d.view(x.id);
    const v = got?.id === x.id ? got : undefined;
    const project = (v ? d.projectOf(v) : null) ?? x.project;
    const hands = handsOffOf(v, x.id, x.slug, { nameOf: d.nameOf });
    const stopped = !!v && d.crashed(v);
    const ended = d.ended(x);
    const name = nameFor(v, d, x.id);
    const row: TempRow = {
      id: x.id, slug: x.slug, folder: cleanName(path.join(state.base, x.slug, x.id), 300), project,
      projectName: project ? d.projects.find((p) => p.path === project)?.name ?? path.basename(project) : null,
      bytes: x.bytes, files: x.files, newest: x.newest,
      state: ended || stopped ? 'ended' : !v ? 'unsure' : v.status === 'working' || v.status === 'needs_input' ? 'running' : 'idle',
      ...(!ended && v?.status === 'working' ? { doing: 'working' as const } : {}),
      ...(!ended && v?.status === 'needs_input' ? { doing: 'asking' as const } : {}),
      ...(!ended && !stopped && v?.status === 'failed' ? { doing: 'failed' as const } : {}),
      ...(name ? { name } : {}), ...(v?.hidden ? { hidden: true as const } : {}), ...(hands ? { handsOff: hands } : {}),
      can: false,
    };
    if (hands) row.why = HANDS_OFF[hands];
    else if (ended) {
      const next = project ? taker.get(project) : undefined;
      if (next) {
        const left = x.newest + ENDED_DAYS * DAY - d.now;
        const request = d.requestOf(next);
        row.instead = { id: next.id, name: nameFor(next, d, next.id) ?? `session ${next.id.slice(0, 8)}`, removable: left <= 0, ...(left > 0 ? { inDays: Math.ceil(left / DAY) } : {}), ...(request ? { request } : {}) };
      } else row.why = project ? "It has ended, and none of its project's sessions is running." : "It has ended, and it wasn't in a project, so no other session can be asked about it.";
    } else if (!v) row.why = "CodeWorks doesn't know this session, and a Claude Code is running in its folder, so it can't tell whether it has ended.";
    else {
      const no = refusalOf(v, d);
      if (no) row.why = no;
      else {
        row.can = true;
        const r = d.requestOf(v);
        if (r) row.request = r;
      }
    }
    rows.push(row);
  }
  const projects = d.projects;
  const likely = state.loose.patterns.flatMap((p: TempPattern) => {
    const hit = likelyProject(p.pattern, projects);
    return hit ? [{ pattern: p.pattern, project: hit.name }] : [];
  });
  return { at: d.now, rows, likely, boxes: d.views.filter((v) => boxOfView(v) && v.status !== 'done').length, offLimits: { count: 0, bytes: 0 } };
}

function depsOf(ctx: Ctx, now = Date.now()): TempListDeps {
  const t = tempSpace(ctx);
  const a = t.attributionNow();
  const roots = scanRootsOf(ctx.settings.get());
  const u = upNext(ctx);
  const projectOf = (v: SessionView) => { const f = launchFolder(v); return f ? projectFolderOf(f, roots)?.path ?? null : null; };
  const requests = new Map<string, TempRequest | undefined>(); // one stand-in may serve hundreds of ended rows
  const requestOf = (v: SessionView): TempRequest | undefined => {
    if (requests.has(v.id)) return requests.get(v.id);
    const seen = u.list(v);
    const last = (seen.list ?? []).filter((j: UpNextJob) => j.tempCleanup).sort((a, b) => a.addedAt - b.addedAt).pop();
    const r: TempRequest | undefined = !last ? undefined
      : last.status === 'sent' ? { state: 'sent', at: last.sentAt ?? last.addedAt, ...(last.endedAt === undefined && now - (last.sentAt ?? last.addedAt) < OPEN_MS ? { open: true as const } : {}) }
      : last.status === 'failed' ? { state: 'failed', at: last.addedAt }
      : { state: 'waiting', at: last.addedAt, hold: seen.hold };
    requests.set(v.id, r);
    return r;
  };
  return {
    now, views: ctx.sessions.list(), view: (id) => ctx.sessions.get(id), projectOf, projects: a.projects,
    ended: t.endedTest(), hasList: (v) => !!u.fileOf(v), nameOf: (id) => ctx.sessions.nameOf(id), requestOf,
    crashed: (v) => v.status === 'failed' && !turnFailed(u.turnOf(v.id)),
  };
}

/** The Temp space list as it is now. */
export function tempList(ctx: Ctx): TempList {
  return buildTempList(tempSpace(ctx).state, depsOf(ctx));
}

/**
 * Clean up: line the request up for this session. Everything the list decided is decided again here, for this session
 * now: a window's old list, or a call that names another session, gets a refusal and nothing is sent. A session with a
 * request not yet gone gets no second one. Only text that starts as Temp cleanup's request goes this way: a signed-in
 * browser can already type anything into a session (/input), so this is a guard against mistakes, not a wall.
 */
export function sendTempCleanup(ctx: Ctx, id: string, text: unknown): { job: UpNextJob; already: boolean; hold: Hold | null } {
  if (typeof text !== 'string' || !text.startsWith(TEMP_CLEANUP_START)) throw httpError(400, 'Only the Temp cleanup request goes this way.');
  const d = depsOf(ctx);
  const v = d.view(id);
  if (!v || v.id !== id) throw httpError(404, "CodeWorks doesn't know this session.");
  if (v.status === 'done') throw httpError(409, 'This session has ended, so it can\'t be told anything.');
  const no = refusalOf(v, d);
  if (no) throw httpError(409, no);
  const u = upNext(ctx);
  const now = u.list(v);
  const waiting = (now.list ?? []).find((j) => j.tempCleanup && j.status !== 'sent');
  if (waiting) return { job: waiting, already: true, hold: now.hold };
  const job = u.add(v, { text }, { tempCleanup: true });
  return { job, already: false, hold: u.list(v).hold };
}

/**
 * Just before a waiting request is typed (services/upNext.ts checkOne): why it must not go after all, or null. It was
 * written when it was pressed, so: it may be too old; the session may have become one that is refused (renamed to a
 * hands-off name); or a folder it says may be removed may belong to a session running
 * again. A running session's id appears in the words only in that list of folders.
 */
export function tempCleanupVeto(ctx: Ctx, v: SessionView, job: Pick<UpNextJob, 'addedAt' | 'text'>, now = Date.now()): string | null {
  if (now - job.addedAt > TEMP_REQUEST_DAYS * DAY) return 'it waited too long, so its sizes and folders are out of date.';
  const d = depsOf(ctx, now);
  const no = refusalOf(v, d);
  if (no) return no;
  return d.views.some((x) => x.id !== v.id && x.status !== 'done' && job.text.includes(`/${x.id}\``)) ? 'a folder it names belongs to a session that is running again.' : null;
}
