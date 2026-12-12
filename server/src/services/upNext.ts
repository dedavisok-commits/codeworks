import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from '../config.js';
import type { Ctx } from '../ctx.js';
import type { CwEvent } from '../lib/events.js';
import type { SessionView } from '../lib/state.js';
import { parseChecklist } from '../lib/checklist.js';
import { readRegularFile } from './boardWatcher.js';
import { limitsOf } from './accountLimits.js';
import { hearing, type SessionHearing } from './hearing.js';
import { boxOfView, notOnBoxes } from './remote/sessionBox.js';
import { fuelHold } from '../features/fuel-stop/hold.js';
import { sleepingFor } from '../features/sleep/upnext.js';
import { parkHolds } from '../features/park/hold.js';
import { sessionLocks } from './sessionLocks.js';
import { makePrivateDir } from './sessions.js';
import { dialogOpen, inputBoxEmpty, sendText, type Typist } from './submit.js';
import { typedAt } from './typing.js';
import { stripSidePanel } from '../lib/prompt.js';

/**
 * Up next: the owner's job queue for one session. He lines up jobs (messages for Claude) while it works; each waits until the
 * session is free (its turn has ended, no question is on screen, nothing was typed there in the last minute, its step
 * checklist is all ticked, nothing is left in Claude's input line) and then goes through the normal Send (submit.ts
 * sendText, under the session's typing lock), one at a time and in order. He can edit, reorder, pause or delete a job before
 * it goes, and a job can wait for a set time or for his 5-hour limit to reset (the usage limits the bridge mod reports).
 *
 * The list is a JSON file in CodeWorks' own state folder (config.ts STATE_DIR/up-next, folder 0700, files 0600), never in
 * the project: a job becomes a message typed as the owner's, so it must live where no Claude session is told to write. A
 * project's .codeworks folder (and a folder session's own folder, which it is given with --add-dir) is written by the
 * sessions themselves, so a queue there would let any session hand itself, or another project's session, "the owner says go"
 * messages. A file left at the old place (<project>/.codeworks/next-<id8>.json) is never read.
 *
 * Each list is keyed by the session's launch id, the id its step checklist is named after (task-<id8>.md, or a folder
 * session's FOLDER_SESSIONS_DIR/<id8>/task.md), plus a short hash of that checklist's path: so the list stays through
 * /clear and Resume (which keep the checklist), and two sessions never share one. Not for sessions on other boxes (their
 * checklist is a file on the box) or sessions CodeWorks didn't start (no checklist, so no list).
 *
 * When a turn has really ended. The session's status says "idle" at a Stop hook, but CodeWorks' Stop hook runs before
 * the bridge mod decides whether to send Claude back (the checklist nudge, an open Ask AI question), and the
 * `claude agents` list can be a poll behind; either can say idle in the middle of a turn. Per session (`turns`, filled
 * from the events table after a CodeWorks restart) CodeWorks keeps the last main-thread prompt, Stop (or StopFailure, or
 * Claude Code's "waiting for your input" notification), bridge end-of-turn report (its turn.complete, POST
 * /api/mod/usage for the main thread), launch, and the last event of any kind (turnOpen). The newest prompt's turn has
 * ended when the session was launched again since (a new Claude process runs no turn), or when a Stop came after it and
 * then either the bridge's report (which comes after every Stop hook, so never at a Stop the bridge sends back: the fast
 * way) or a minute with nothing at all from the session (a turn ended by Esc or by an API error or the usage limit, which
 * the bridge may not report). A sent job also keeps its own (`turnAt`, `endedAt`), so it holds through /clear and a
 * CodeWorks restart. And the screen has the last word, every time: while Claude's working line ("esc to interrupt")
 * shows, nothing is typed, so a Stop the bridge sent back with Claude then thinking quietly for a minute still holds.
 *
 * Conservative by design (it types into a session by itself): when in doubt it holds and the window says why. It holds
 * only on this session's own signals, never on anything a program without CodeWorks' key can send. A session
 * just launched (or moved to by a handoff) waits until its hooks and its bridge have both been heard; a session that has
 * written (or been asked for) its handoff waits for the new session; a session that ended has its waiting jobs paused
 * from the moment its end is first seen.
 */

export const MAX_JOB = 20_000;
/** Jobs waiting at once. */
export const MAX_WAITING = 50;
/** Sent jobs kept per session: past this, the oldest go. */
export const MAX_SENT_KEPT = 100;
/** A list file bigger than this reads as empty, so no save makes one. */
export const MAX_FILE = 2 * 1024 * 1024;
/** Typing in a session holds its next job this long. */
export const TYPED_QUIET_MS = 60_000;
/** After a job is sent, the next one waits for the turn it started to end; at most this long (a /command starts no turn). */
export const JUST_SENT_MS = 10 * 60_000;
/** A job waiting for the 5-hour limit goes this long after the reset, so the new window has surely started. */
export const RESET_GRACE_MS = 60_000;
/** The furthest ahead a job can be set to wait. */
export const MAX_AHEAD_MS = 7 * 24 * 3600_000;
/** How often the queues are looked at. */
export const CHECK_EVERY_MS = 5_000;
/** A screen-based reason (seen under the lock) stays in the window's answer this long. */
const SCREEN_REASON_MS = 15_000;
/** A session marked done counts as ended (its waiting jobs pause) once it has stayed so this long: a /clear passes through done. */
export const ENDED_GRACE_MS = 30_000;
/** A turn with a Stop after its prompt but no bridge report (Esc, an API error, the usage limit) counts as ended once nothing has come from the session for this long. */
export const QUIET_END_MS = 60_000;
/** A handoff asked for or written holds the session's jobs this long (routes/handoffs.ts HANDOFF_WATCH_MS, the same day). */
export const HANDOFF_HOLD_MS = 24 * 3600_000;
/** Sessions whose turns are tracked in memory at once (the oldest are dropped, then read again from the events table). */
const MAX_TRACKED = 500;
const MAX_CHECKLIST = 256 * 1024;
/** What may not be in a job: control characters other than line breaks and tabs (C0, DEL and C1), as submit.ts types them. */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
/** Claude Code's "waiting for your input" notification: Claude is at its prompt (after Esc, it is the only sign). */
const waitingForInput = (e: Pick<CwEvent, 'kind' | 'payload'>) => e.kind === 'notification' && !!e.payload && typeof e.payload === 'object' && (e.payload as Record<string, unknown>).notification_type === 'idle_prompt';
/** An event that came from the session (or CodeWorks about it), not one of Up next's own. */
const fromSession = (e: Pick<CwEvent, 'kind' | 'host'>) => !e.host && !e.kind.startsWith('upnext_');

export type UpNextStatus = 'waiting' | 'sending' | 'sent' | 'failed';
/** `account`: the Claude account whose reset a 'reset' wait was set for (absent: Main, or a job from before accounts). */
export type UpNextWait = { kind: 'time'; at: number } | { kind: 'reset'; at: number; account?: '1' | '2' };
export interface UpNextJob {
  id: string;
  text: string;
  addedAt: number;
  editedAt?: number;
  status: UpNextStatus;
  /** Held back: the jobs after it go first. */
  paused: boolean;
  wait?: UpNextWait;
  sentAt?: number;
  /** A sent job: when the turn it started began (the session's next prompt), and when that turn really ended (the bridge's report). */
  turnAt?: number;
  endedAt?: number;
  /** Paused by CodeWorks, not the owner: 'ended', the session ended (or was resumed) while it waited. Resume clears it. */
  pausedWhy?: 'ended' | 'parked';
  /** When the owner last let it go (added unpaused, or pressed Resume): a job let go after the session ended may go when it runs again. */
  goAt?: number;
  /** Why it didn't send (failed). */
  error?: string;
  /**
   * The Temp space list's Clean up request (services/tempList.ts): it waits its turn like any job, but not for the checklist
   * (a session mid-way through its steps still clears its temp files), and its text names this session's own folders, so
   * a handoff drops it rather than carry it to the new session.
   */
  tempCleanup?: true;
  /**
   * Park the fleet's request (features/park/): lined up by the server on the owner's press, at the front of the list, not held by the
   * step checklist (a session mid-way through its steps still stops at a safe point). Never set from the window's body.
   */
  park?: true;
  /** Added from the person's own browser (routes/upNext.ts, lib/personCheck.ts), so it counts as their say-so: Sleep wakes a sleeping session for it, and only for such a job. */
  byPerson?: true;
}
/** `endedSeen`: when CodeWorks last saw this list's session ended (its waiting jobs were paused then). */
export interface UpNextFile { v: 1; next: number; jobs: UpNextJob[]; endedSeen?: number }

/**
 * Why the next job isn't going now. `until`: when that ends (a set time, the reset, a minute after typing), `count`: unticked
 * checklist steps, `job`: the job it is about, `text`: the checklist step that waits on the owner, what CodeWorks can't hear,
 * what it hasn't heard yet from a new session, or the handoff's stage (asked, written, continued); `since`: when the
 * turn still open began (turn-open), and `until` there: when it counts as ended if nothing more comes from the session.
 */
export type HoldCode =
  | 'not-running'
  | 'failed'
  | 'paused'
  | 'ended'
  | 'time'
  | 'reset'
  | 'handed-off'
  | 'not-heard'
  | 'new-session'
  | 'working'
  | 'question'
  | 'turn-open'
  | 'just-sent'
  | 'typed'
  | 'checklist'
  | 'checklist-owner'
  | 'unsent-text'
  | 'no-input'
  | 'busy'
  | 'turn-failed'
  | 'fuel';
export interface Hold { code: HoldCode; until?: number; count?: number; job?: string; text?: string; since?: number }
/**
 * What is known of a session's turns (event times): its last main-thread prompt (`promptAt`); its last main-thread Stop,
 * StopFailure or "waiting for your input" notification (`stopAt`); the bridge's last end-of-turn report (`endAt`); its
 * last launch by CodeWorks (`launchAt`); the last event of any kind from it, Up next's own left out (`heardAt`); its last
 * StopFailure (`failAt`) and the last time CodeWorks found its Claude gone (`crashAt`).
 */
export interface TurnState { promptAt?: number; stopAt?: number; endAt?: number; launchAt?: number; heardAt?: number; failAt?: number; crashAt?: number }

/**
 * The newest prompt's turn, while it may still run: when it began (`since`) and, once a Stop has come after it with no
 * bridge report, when it counts as ended if nothing more comes from the session (`until`). null: no prompt, or its turn
 * is over: a launch since (the dead run's turn is gone), or a Stop after it followed by the bridge's report or by
 * QUIET_END_MS with nothing from the session. The report must come after that Stop: one for the turn before can arrive
 * just after the next prompt (the bridge reads the usage first).
 */
export function turnOpen(t: TurnState | undefined, now: number): { since: number; until?: number } | null {
  const p = t?.promptAt;
  if (!t || p === undefined) return null;
  if (t.launchAt !== undefined && t.launchAt >= p) return null;
  if (t.stopAt === undefined || t.stopAt <= p) return { since: p };
  if (t.endAt !== undefined && t.endAt >= t.stopAt) return null;
  const until = Math.max(t.heardAt ?? t.stopAt, t.stopAt) + QUIET_END_MS;
  return now >= until ? null : { since: p, until };
}

/** The session's 'failed' status comes from a turn that ended with an error (StopFailure), with its Claude still running. */
export function turnFailed(t: TurnState | undefined): boolean {
  const f = t?.failAt;
  return f !== undefined && (t!.crashAt === undefined || f > t!.crashAt) && (t!.launchAt === undefined || f >= t!.launchAt) && (t!.promptAt === undefined || f >= t!.promptAt);
}
export type HandoffStage = 'asked' | 'written' | 'continued';
export interface UpNextList {
  list: UpNextJob[] | null;
  reason?: 'other-box' | 'not-codeworks';
  /** Why the next job waits (null: it goes within a few seconds, or there is none). */
  hold: Hold | null;
  /** When the 5-hour limit resets, as CodeWorks last read it (null: not known, or already past). */
  fiveHourReset: number | null;
  /** The latest reading has a weekly window but no 5-hour one: the plan has no 5-hour limit (a later reading with one brings it back). */
  noFiveHour: boolean;
}

type Limits = { fiveHour: { percent: number; resetsAt: string } | null; week?: { percent: number; resetsAt: string } | null } | null | undefined;

/** True when the latest reading has a weekly window but no 5-hour one: no 5-hour limit, as opposed to no reading at all. */
export function noFiveHourLimit(limits: Limits): boolean {
  return !!limits && !limits.fiveHour && !!limits.week;
}

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const JID = /^j\d{1,6}$/;
const STATUSES: readonly UpNextStatus[] = ['waiting', 'sending', 'sent', 'failed'];
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const isTime = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const emptyFile = (): UpNextFile => ({ v: 1, next: 1, jobs: [] });
export const NOT_CODEWORKS = "Up next works in sessions CodeWorks started; this one wasn't.";
/** Where the lists are: CodeWorks' own state folder, which no session is told to write in. */
export const UP_NEXT_DIR = path.join(STATE_DIR, 'up-next');

/**
 * The queue file of the session whose step checklist is `taskFile`, in `dir` (CodeWorks' state folder), or null (no
 * checklist, or not one CodeWorks names): <id8>-<hash of the checklist's path>.json. Never anywhere the session writes.
 */
export function upNextFileFor(taskFile: string | null | undefined, dir: string = UP_NEXT_DIR): string | null {
  if (!taskFile || !path.isAbsolute(taskFile)) return null;
  const base = path.basename(taskFile);
  const m = /^task-([0-9A-Za-z_-]{1,64})\.md$/.exec(base);
  const id = m ? m[1] : base === 'task.md' && /^[0-9a-f]{8}$/i.test(path.basename(path.dirname(taskFile))) ? path.basename(path.dirname(taskFile)) : null;
  if (!id) return null;
  const hash = crypto.createHash('sha256').update(path.resolve(taskFile)).digest('hex').slice(0, 16);
  return path.join(path.resolve(dir), `${id.slice(0, 8)}-${hash}.json`);
}

function cleanJob(x: unknown): UpNextJob | null {
  if (!isObj(x) || typeof x.id !== 'string' || !JID.test(x.id) || typeof x.text !== 'string') return null;
  // What a file holds is typed as the owner's too, so it gets the same cleaning as what the window sends (jobText).
  const text = x.text.replace(/\r\n?/g, '\n').replace(CONTROL, '');
  if (!text.trim() || text.length > MAX_JOB) return null;
  if (!isTime(x.addedAt) || !STATUSES.includes(x.status as UpNextStatus) || typeof x.paused !== 'boolean') return null;
  const j: UpNextJob = { id: x.id, text, addedAt: x.addedAt, status: x.status as UpNextStatus, paused: x.paused };
  for (const k of ['editedAt', 'sentAt', 'turnAt', 'endedAt', 'goAt'] as const) {
    const at = x[k];
    if (at !== undefined) { if (!isTime(at)) return null; j[k] = at; }
  }
  if (x.pausedWhy !== undefined) { if (x.pausedWhy !== 'ended' && x.pausedWhy !== 'parked') return null; if (j.paused) j.pausedWhy = x.pausedWhy; }
  if (x.error !== undefined) { if (typeof x.error !== 'string' || x.error.length > 1000) return null; j.error = x.error; }
  if (x.tempCleanup === true) j.tempCleanup = true;
  if (x.byPerson === true) j.byPerson = true;
  if (x.park === true) j.park = true;
  if (x.wait !== undefined) {
    const w = x.wait;
    if (!isObj(w) || (w.kind !== 'time' && w.kind !== 'reset') || !isTime(w.at)) return null;
    j.wait = { kind: w.kind, at: w.at };
  }
  if (j.status === 'sent' && j.sentAt === undefined) return null;
  return j;
}

/** A queue file's contents, every field checked: anything not valid JSON of this shape is an empty list; bad jobs are dropped. */
export function parseUpNextFile(raw: string): UpNextFile {
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return emptyFile(); }
  if (!isObj(j) || j.v !== 1 || !Array.isArray(j.jobs)) return emptyFile();
  const jobs: UpNextJob[] = [];
  for (const x of j.jobs) {
    const job = cleanJob(x);
    if (job && !jobs.some((o) => o.id === job.id)) jobs.push(job);
  }
  const top = jobs.reduce((m, q) => Math.max(m, Number(q.id.slice(1))), 0);
  const next = Number.isInteger(j.next) && (j.next as number) >= 1 ? (j.next as number) : 1;
  return { v: 1, next: Math.max(next, top + 1), jobs, ...(isTime(j.endedSeen) ? { endedSeen: j.endedSeen } : {}) };
}

/** The job that goes next: the first waiting one that isn't paused. */
export function nextJob(jobs: UpNextJob[]): UpNextJob | undefined {
  return jobs.find((j) => j.status === 'waiting' && !j.paused);
}

/** The job sent last (the newest sentAt), if any. */
export function lastSentJob(jobs: UpNextJob[]): UpNextJob | undefined {
  let last: UpNextJob | undefined;
  for (const j of jobs) if (j.status === 'sent' && (j.sentAt ?? 0) >= (last?.sentAt ?? -1)) last = j;
  return last;
}

/** The owner's job text: line breaks kept, other control characters (C0, DEL, C1) dropped, trimmed, 1 to 20,000 characters. */
export function jobText(text: unknown): string {
  const t = typeof text === 'string' ? text.replace(/\r\n?/g, '\n').replace(CONTROL, '').trim() : '';
  if (!t) throw httpError(400, 'Type the job first.');
  if (t.length > MAX_JOB) throw httpError(400, 'That job is too long (over 20,000 characters).');
  return t;
}

/** When the 5-hour limit resets, from CodeWorks' last reading of the usage limits; null when unknown or past. */
export function fiveHourReset(limits: Limits, now: number): number | null {
  const at = Date.parse(limits?.fiveHour?.resetsAt ?? '');
  return Number.isFinite(at) && at > now ? at : null;
}

/**
 * What a job waits for, from what the window sent: nothing (null or absent), { kind: 'time', at } (a time from now up to 7
 * days ahead), or { kind: 'reset' } (the 5-hour limit's next reset, which CodeWorks must have read).
 */
export function parseWait(x: unknown, limits: Limits, now: number, account?: '1' | '2'): UpNextWait | undefined {
  if (x === undefined || x === null) return undefined;
  if (!isObj(x)) throw httpError(400, 'wait must be { kind: "time", at } or { kind: "reset" }.');
  if (x.kind === 'time') {
    if (!isTime(x.at)) throw httpError(400, 'Pick a time for the job to wait for.');
    if (x.at < now - 60_000) throw httpError(400, 'That time has already passed.');
    if (x.at > now + MAX_AHEAD_MS) throw httpError(400, 'A job can wait at most 7 days.');
    return { kind: 'time', at: Math.round(x.at) };
  }
  if (x.kind === 'reset') {
    const at = fiveHourReset(limits, now);
    if (at === null && noFiveHourLimit(limits)) throw httpError(409, "Your plan has no 5-hour limit, so there is no reset to wait for. Pick a time instead.");
    if (at === null) throw httpError(409, "CodeWorks doesn't know when your 5-hour limit resets yet (it reads it while Claude works). Try again once a session has worked a little, or pick a time instead.");
    return { kind: 'reset', at, ...(account === '2' ? { account } : {}) };
  }
  throw httpError(400, 'wait must be { kind: "time", at } or { kind: "reset" }.');
}

/**
 * The checklist's unticked steps (0 when there is none, or it is from an earlier session in this folder), and the first
 * of them whose Who line names the owner (null when none does): Claude can't tick that one, so the window names it.
 */
export function checklistNow(v: Pick<SessionView, 'taskFile' | 'startedAt'>): { unchecked: number; ownerStep: string | null } {
  const none = { unchecked: 0, ownerStep: null };
  if (!v.taskFile) return none;
  try {
    const st = fs.statSync(v.taskFile);
    if (!st.isFile() || st.size > MAX_CHECKLIST || st.mtimeMs < v.startedAt - 5_000) return none; // as /api/mod/checklist reads it
    const open = parseChecklist(fs.readFileSync(v.taskFile, 'utf8')).steps.filter((s) => !s.done);
    const his = open.find((s) => s.waitsOnOwner);
    return { unchecked: open.length, ownerStep: his ? short(his.text, 200) : null };
  } catch { return none; }
}
/** The checklist's unticked steps, or 0 when there is none (or it is from an earlier session in this folder). */
export function uncheckedSteps(v: Pick<SessionView, 'taskFile' | 'startedAt'>): number { return checklistNow(v).unchecked; }

/**
 * Why CodeWorks can't trust what it knows of this session's state, in plain words, or null when it can: this session's
 * own hooks or bridge gone quiet ("Can CodeWorks hear Claude?" flags it from calls made with CodeWorks' key). Nothing
 * for every session counts here: calls refused for a wrong key can come from any program on the box without the key,
 * which could otherwise hold every list for as long as it liked.
 */
export function notHeard(mine: Pick<SessionHearing, 'flag'> | null | undefined): string | null {
  return mine?.flag?.text ?? null;
}

/** Where a session's handoff stands, as the window's handoffStage says: asked or written (for a day), continued, or null. */
export function handoffHold(h: SessionView['handoff'] | undefined, now: number): HandoffStage | null {
  if (!h) return null;
  // A fresh handoff that went through (the session was cleared and carries on): nothing is held, its lined-up jobs go on.
  // One that failed (the owner carried on in the session, say) holds nothing either: he is working there, so Up next's usual
  // typing and idle rules decide, rather than a day's hold (unless he then starts a new session from the file: continued).
  if (h.fresh?.state === 'done' || (h.fresh?.state === 'failed' && !h.next)) return null;
  if (h.next) return 'continued';
  if (h.writtenAt) return now - h.writtenAt <= HANDOFF_HOLD_MS ? 'written' : null;
  return now - h.askedAt <= HANDOFF_HOLD_MS ? 'asked' : null;
}

export interface GateInput {
  v: Pick<SessionView, 'status' | 'tmux' | 'hostDown'> & Partial<Pick<SessionView, 'handoff' | 'account'>>;
  /** What is known of the session's turns (turnOpen says whether the newest is still open). */
  turn?: TurnState;
  /** A session just launched: what of it hasn't been heard yet ("its hooks", "its bridge"), or null when both have. */
  fresh?: string | null;
  jobs: UpNextJob[];
  now: number;
  typedAt?: number;
  unchecked: number;
  /** The first unticked checklist step that waits on the owner. */
  ownerStep?: string | null;
  /** Why CodeWorks can't hear the session properly (notHeard), or null. */
  notHeard?: string | null;
  limits: Limits;
  /** The Hard fuel stop (features/fuel-stop/hold.ts): a ceiling is reached, so nothing is sent until it is raised or the window resets. */
  fuel?: { until?: number; text: string } | null;
}

/**
 * Why the next job can't go now, from what CodeWorks knows without looking at the screen; null when it can (the screen is
 * looked at next, under the lock). Checked in this order, so the window names the first thing in the way.
 */
export function hold(g: GateInput): Hold | null {
  const { v, jobs, now } = g;
  const typing = jobs.find((j) => j.status === 'sending');
  if (typing) return { code: 'busy', job: typing.id };
  const failed = jobs.find((j) => j.status === 'failed');
  if (failed) return { code: 'failed', job: failed.id };
  const job = nextJob(jobs);
  if (!job) {
    const waiting = jobs.filter((j) => j.status === 'waiting');
    if (!waiting.length) return null;
    return waiting.some((j) => j.pausedWhy === 'ended') ? { code: 'ended' } : { code: 'paused' };
  }
  // 'failed' is a Claude that exited, or a turn that ended with an error (the usage limit, an API error) in a Claude
  // still at its prompt: only the second may be typed into.
  if (!v.tmux || v.status === 'done' || (v.status === 'failed' && !turnFailed(g.turn)) || v.hostDown) return { code: 'not-running', job: job.id };
  if (g.fuel) return { code: 'fuel', text: g.fuel.text, ...(g.fuel.until !== undefined ? { until: g.fuel.until } : {}), job: job.id };
  if (job.wait?.kind === 'time' && now < job.wait.at) return { code: 'time', until: job.wait.at, job: job.id };
  if (job.wait?.kind === 'reset') {
    const maxed = (g.limits?.fiveHour?.percent ?? 0) >= 100 ? fiveHourReset(g.limits, now) : null;
    // Set for another account's reset (the session moved since): what counts is the account it is on now.
    const moved = (job.wait.account ?? '1') !== (g.v.account ?? '1');
    const until = moved ? maxed ?? 0 : Math.max(job.wait.at + RESET_GRACE_MS, maxed ?? 0);
    if (now < until) return { code: 'reset', until, job: job.id };
  }
  // The last turn ended with an error (the usage limit, an API error): the next job would likely hit the same wall. With
  // the 5-hour limit used up, wait for its reset; otherwise wait until the owner sends something himself (his own prompt
  // starts a new turn and ends this hold). A job set to wait for the reset is decided by the block above.
  if (v.status === 'failed' && turnFailed(g.turn) && job.wait?.kind !== 'reset') {
    if ((g.limits?.fiveHour?.percent ?? 0) >= 100) {
      // The limit was used up: wait for its reset (a reading whose reset is already past means it has reset).
      const reset = fiveHourReset(g.limits, now);
      if (reset !== null) return { code: 'reset', until: reset + RESET_GRACE_MS, job: job.id };
    } else return { code: 'turn-failed', job: job.id };
  }
  // Its work moves to a new session (or is about to): nothing more is typed here by itself.
  const handoff = handoffHold(v.handoff, now);
  if (handoff) return { code: 'handed-off', text: handoff, job: job.id };
  // The session's status and turn ends come from its hooks and its bridge: while they don't arrive, none of it is known.
  if (g.notHeard) return { code: 'not-heard', text: g.notHeard, job: job.id };
  if (g.fresh) return { code: 'new-session', text: g.fresh, job: job.id };
  if (v.status === 'needs_input') return { code: 'question', job: job.id };
  if (v.status === 'working') return { code: 'working', job: job.id };
  // The newest prompt's turn (the owner's, a job's, anyone's) isn't known to have ended (turnOpen): it may still run (an idle
  // status may be a Stop the bridge then sent back, or a stale `claude agents` poll).
  const open = turnOpen(g.turn, now);
  if (open) return { code: 'turn-open', since: open.since, ...(open.until !== undefined ? { until: open.until } : {}), job: job.id };
  // The job sent last: only the bridge's end-of-turn report, after the prompt it started, says its turn is over. After
  // 10 minutes with none (a /command starts no turn) the next may go, if the screen shows Claude isn't working.
  const last = lastSentJob(jobs);
  if (last && last.endedAt === undefined && now - last.sentAt! < JUST_SENT_MS) return { code: 'just-sent', until: last.sentAt! + JUST_SENT_MS, job: job.id };
  if (g.typedAt !== undefined && now - g.typedAt < TYPED_QUIET_MS) return { code: 'typed', until: g.typedAt + TYPED_QUIET_MS, job: job.id };
  if (job.tempCleanup || job.park) return null; // the Temp space list's and Park's requests don't wait for the checklist
  if (g.unchecked > 0 && g.ownerStep) return { code: 'checklist-owner', count: g.unchecked, text: g.ownerStep, job: job.id };
  if (g.unchecked > 0) return { code: 'checklist', count: g.unchecked, job: job.id };
  return null;
}

/**
 * Claude is working, from its screen: its working line's "esc to interrupt", in the lines under its input box (where
 * Claude Code shows it beside the mode) or the spinner line just above the box. Only there, so text in the conversation
 * that quotes the words never counts.
 */
export function claudeWorking(screen: string): boolean {
  const lines = stripSidePanel(screen).split('\n').map((l) => l.replace(/\s+$/, ''));
  const RULE_LINE = /^\s*─{8,}/;
  let bottom = -1;
  for (let i = lines.length - 1; i >= 0 && lines.length - i <= 12; i--) if (/^\s*─{8,}\s*$/.test(lines[i])) { bottom = i; break; }
  if (bottom < 0) return false;
  let top = -1;
  for (let i = bottom - 1; i >= 0 && bottom - i <= 15; i--) if (RULE_LINE.test(lines[i])) { top = i; break; }
  const below = lines.slice(bottom + 1);
  const spinner = top < 0 ? [] : lines.slice(Math.max(0, top - 4), top);
  return below.some((l) => /\besc to interrupt\b/i.test(l)) || spinner.some((l) => /^\s*\S\s+\S.*…\s*\(.*\besc to interrupt\b.*\)/i.test(l));
}

/**
 * Why the next job can't go, from Claude's screen (read under the lock): a question, Claude still working, text left in
 * the input line, no input line.
 */
export function screenHold(screen: string, job: string): Hold | null {
  if (dialogOpen(screen)) return { code: 'question', job };
  if (claudeWorking(screen)) return { code: 'working', job };
  const box = inputBoxEmpty(screen);
  if (box === false) return { code: 'unsent-text', job };
  if (box === null) return { code: 'no-input', job };
  return null;
}

/** A folder reached through no link: lstat says folder, and its real path is its path. */
function realFolder(dir: string): boolean {
  try { return fs.lstatSync(dir).isDirectory() && fs.realpathSync(dir) === path.resolve(dir); } catch { return false; }
}

const short = (s: string, n: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

export const DIDNT_SEND = "It's in Claude's input line but didn't send (Claude may have opened a question first). Look at the Terminal window, then send or clear it there, and Try again or Delete here.";
export const RESTARTED = "CodeWorks restarted while typing this job, so it may or may not have gone. Look at the Conversation window, then Try again or Delete.";

export interface UpNextOptions {
  now?: () => number;
  /** The terminal a session is typed into (tests); by default this server's tmux. */
  termOf?: (v: SessionView) => Typist;
  /** Waits inside Send (tests make them instant). */
  sleep?: (ms: number) => Promise<unknown>;
  /** Where the lists are kept (default UP_NEXT_DIR, in CodeWorks' state folder; tests pass a temp folder). */
  dir?: string;
}

export class UpNext {
  private readonly now: () => number;
  private readonly termOf: (v: SessionView) => Typist;
  private readonly sleep?: (ms: number) => Promise<unknown>;
  private readonly dir: string;
  private cache = new Map<string, { mtimeMs: number; size: number; data: UpNextFile }>();
  /** Why a waiting Temp space request must not go after all (set by routes/tempSpace.ts); null: it may. */
  vetoTempCleanup?: (v: SessionView, job: UpNextJob, now: number) => string | null;
  /** Jobs this process is typing now (file → job id). */
  private inflight = new Map<string, string>();
  /** The last reason seen on the screen, per file. */
  private screenHolds = new Map<string, { hold: Hold; at: number }>();
  private interval: NodeJS.Timeout | null = null;
  private checking = false;

  constructor(private readonly ctx: Ctx, o: UpNextOptions = {}) {
    this.now = o.now ?? Date.now;
    this.termOf = o.termOf ?? (() => ctx.tmux);
    this.sleep = o.sleep;
    this.dir = path.resolve(o.dir ?? UP_NEXT_DIR);
  }

  /** The queue file of a session, in CodeWorks' state folder (none for one on another box, or one CodeWorks didn't start). */
  fileOf(v: SessionView | undefined): string | null { return boxOfView(v) ? null : upNextFileFor(v?.taskFile, this.dir); }

  /** The queue in `file`: empty when missing, a link, not a plain file, in a linked folder, over 2 MB or not valid. Cached by mtime and size. */
  read(file: string): UpNextFile {
    let st: fs.Stats;
    try { st = fs.lstatSync(file); } catch { this.cache.delete(file); return emptyFile(); }
    if (!st.isFile() || st.size > MAX_FILE || !realFolder(path.dirname(file))) return emptyFile();
    const c = this.cache.get(file);
    if (c && c.mtimeMs === st.mtimeMs && c.size === st.size) return structuredClone(c.data);
    const buf = readRegularFile(file, MAX_FILE);
    const data = buf ? parseUpNextFile(buf.toString('utf8')) : emptyFile();
    this.cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, data });
    return structuredClone(data);
  }

  /**
   * Save: a new 0600 file renamed over the old one, never written through a link, in CodeWorks' own up-next folder (made
   * 0700 when missing, with no link at any level, and kept 0700).
   */
  private write(file: string, data: UpNextFile) {
    const dir = path.dirname(file);
    if (dir !== this.dir) throw httpError(500, "CodeWorks keeps the Up next lists only in its own state folder.");
    try { makePrivateDir(dir); } catch { /* reported just below */ }
    if (!realFolder(dir)) throw httpError(409, `CodeWorks can't save the Up next list: ${dir} is a link, or not a folder.`);
    if ((fs.statSync(dir).mode & 0o777) !== 0o700) fs.chmodSync(dir, 0o700);
    // Room: the oldest sent jobs go past MAX_SENT_KEPT.
    const sent = data.jobs.filter((j) => j.status === 'sent').sort((a, b) => (a.sentAt ?? 0) - (b.sentAt ?? 0));
    const gone = new Set(sent.slice(0, Math.max(0, sent.length - MAX_SENT_KEPT)));
    data.jobs = data.jobs.filter((j) => !gone.has(j));
    const json = JSON.stringify(data);
    if (Buffer.byteLength(json) > MAX_FILE) throw httpError(413, "This session's Up next list is full. Delete some jobs first.");
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      const fd = fs.openSync(tmp, 'wx', 0o600);
      try { fs.writeFileSync(fd, json); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, file);
    } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing left */ } throw e; }
    const after = fs.lstatSync(file);
    this.cache.set(file, { mtimeMs: after.mtimeMs, size: after.size, data: structuredClone(data) });
  }

  private log(v: SessionView, kind: string, summary: string, job: UpNextJob) {
    this.ctx.sessions.ingest({ ts: this.now(), session_id: v.id, project: v.project, agent: 'main', kind, summary, payload: { job: job.id } });
  }

  private listFile(v: SessionView): string {
    const box = boxOfView(v);
    if (box) throw notOnBoxes(box);
    const file = this.fileOf(v);
    if (!file) throw httpError(409, NOT_CODEWORKS);
    return file;
  }

  /** The usage windows of the account this session runs on (a claude2 session's job waits on claude2's reset). */
  private limits(v: SessionView): Limits { return limitsOf(this.ctx, v.account ?? '1') as Limits; }

  private gate(v: SessionView, jobs: UpNextJob[], now: number): Hold | null {
    const c = checklistNow(v);
    const h = hearing(this.ctx);
    return hold({
      v, jobs, now, typedAt: typedAt(v.tmux), unchecked: c.unchecked, ownerStep: c.ownerStep, limits: this.limits(v),
      notHeard: notHeard(h.session(v.id)), turn: this.turnOf(v.id), fresh: this.notYetHeard(v.id),
      fuel: fuelHold(this.ctx, v, jobs.some((j) => j.status === 'waiting')),
    });
  }

  /* ---------------- what is known of each session's turns ---------------- */

  /** Per session: what is known of its turns (TurnState; `seeded`: the events table was read). */
  private turns = new Map<string, TurnState & { seeded?: boolean }>();

  private turnEntry(id: string): TurnState & { seeded?: boolean } {
    let t = this.turns.get(id);
    if (!t) {
      t = {};
      this.turns.set(id, t);
      while (this.turns.size > MAX_TRACKED) this.turns.delete(this.turns.keys().next().value as string);
    }
    return t;
  }

  /** Keep the later of what is noted and `ts` for `k`. */
  private static later(t: TurnState, k: keyof TurnState, ts: number | undefined) {
    if (ts !== undefined) t[k] = Math.max(ts, t[k] ?? ts);
  }

  /**
   * What is known of a session's turns. The first time in this CodeWorks, it is read from the events table too (a
   * CodeWorks restart forgets it), so a turn that began before the restart is still seen as open.
   */
  turnOf(id: string): TurnState {
    const t = this.turnEntry(id);
    if (!t.seeded) {
      t.seeded = true;
      try {
        const latest = (es: CwEvent[]) => es.reduce<number | undefined>((m, e) => Math.max(m ?? e.ts, e.ts), undefined);
        const local = (kind: string, limit: number) => this.ctx.events.query({ session: id, kind, limit }).filter((e) => !e.host);
        const main = (kind: string, limit: number) => local(kind, limit).filter((e) => e.agent === 'main');
        const stops = [...main('stop', 20), ...main('stop_failure', 20), ...main('notification', 50).filter(waitingForInput)];
        UpNext.later(t, 'promptAt', latest(main('prompt', 20)));
        UpNext.later(t, 'stopAt', latest(stops));
        UpNext.later(t, 'endAt', latest(main('usage', 200).filter((e) => isObj(e.payload) && e.payload.source === 'mod')));
        UpNext.later(t, 'launchAt', latest(local('cw_session_launch', 5)));
        UpNext.later(t, 'failAt', latest(main('stop_failure', 20)));
        UpNext.later(t, 'crashAt', latest(local('cw_session_failed', 5)));
        const heard = latest(this.ctx.events.query({ session: id, limit: 50 }).filter(fromSession));
        UpNext.later(t, 'heardAt', heard === undefined ? undefined : Math.min(heard, this.now()));
      } catch { /* what the events say from now on */ }
    }
    const { seeded: _seeded, ...state } = t;
    return state;
  }

  /**
   * Sessions launched (or resumed) while this CodeWorks runs, until both their hooks and their bridge have been heard
   * after the launch: what "Can CodeWorks hear Claude?" last had from each at the launch (compared, never mixed with this
   * clock). Forgotten in a CodeWorks restart (then the other checks still hold a job).
   */
  private fresh = new Map<string, { hookAt: number | null; bridgeAt: number | null }>();

  /** What of a just-launched session hasn't been heard yet ("its hooks and its bridge", "its hooks", "its bridge"), or null. */
  private notYetHeard(id: string): string | null {
    const f = this.fresh.get(id);
    if (!f) return null;
    const s = hearing(this.ctx).session(id);
    const hooks = s.hookAt !== null && (f.hookAt === null || s.hookAt > f.hookAt);
    const bridge = s.bridgeAt !== null && (f.bridgeAt === null || s.bridgeAt > f.bridgeAt);
    if (hooks && bridge) { this.fresh.delete(id); return null; }
    return !hooks && !bridge ? 'its hooks and its bridge' : !hooks ? 'its hooks' : 'its bridge';
  }

  private launched(id: string) {
    const s = hearing(this.ctx).session(id);
    this.fresh.delete(id);
    this.fresh.set(id, { hookAt: s.hookAt, bridgeAt: s.bridgeAt });
    while (this.fresh.size > MAX_TRACKED) this.fresh.delete(this.fresh.keys().next().value as string);
  }

  /* ---------------- The owner (the Up next window) ---------------- */

  list(v: SessionView): UpNextList {
    const now = this.now();
    const fiveHour = fiveHourReset(this.limits(v), now);
    const noFiveHour = noFiveHourLimit(this.limits(v));
    if (boxOfView(v)) return { list: null, reason: 'other-box', hold: null, fiveHourReset: fiveHour, noFiveHour };
    const file = this.fileOf(v);
    if (!file) return { list: null, reason: 'not-codeworks', hold: null, fiveHourReset: fiveHour, noFiveHour };
    const data = this.read(file);
    try { this.settleStale(v, file, data); } catch { /* shown as it is; the next look tries again */ }
    let h = this.gate(v, data.jobs, now);
    const seen = this.screenHolds.get(file);
    if (!h && seen && now - seen.at < SCREEN_REASON_MS && seen.hold.job === nextJob(data.jobs)?.id) h = seen.hold;
    if (!h && sessionLocks.has(v.tmux ?? '') && nextJob(data.jobs)) h = { code: 'busy', job: nextJob(data.jobs)!.id };
    return { list: data.jobs, hold: h, fiveHourReset: fiveHour, noFiveHour };
  }

  /** `tempCleanup` comes only from services/tempList.ts, never from the window's body. */
  add(v: SessionView, body: { text?: unknown; wait?: unknown; paused?: unknown }, o: { tempCleanup?: true; park?: true; byPerson?: boolean } = {}): UpNextJob {
    const now = this.now();
    const text = jobText(body.text);
    const wait = parseWait(body.wait, this.limits(v), now, v.account);
    const file = this.listFile(v);
    const data = this.read(file);
    if (data.jobs.filter((j) => j.status === 'waiting').length >= MAX_WAITING) throw httpError(409, `${MAX_WAITING} jobs are already waiting. Let some go first.`);
    if (data.next > 999_999) throw httpError(409, "This session's Up next list has used up its job numbers.");
    // A session whose Park row is waiting or parked holds new jobs too (pausedWhy 'parked'); Park's own requests are exempt.
    const heldByPark = body.paused !== true && !o.park && !o.tempCleanup && parkHolds(this.ctx, v);
    const paused = body.paused === true || heldByPark;
    if (!paused) this.noteNotRunning(v, file, data);
    const job: UpNextJob = { id: `j${data.next++}`, text, addedAt: now, status: 'waiting', paused, ...(paused ? {} : { goAt: now }), ...(wait ? { wait } : {}), ...(o.tempCleanup ? { tempCleanup: true as const } : {}), ...(o.park ? { park: true as const } : {}), ...(o.byPerson ? { byPerson: true as const } : {}), ...(heldByPark ? { pausedWhy: 'parked' as const } : {}) };
    // The Temp space request goes to the front, where the window shows it: behind a job held by the checklist it would never go.
    if (o.tempCleanup || o.park) data.jobs.unshift(job); else data.jobs.push(job);
    this.write(file, data);
    this.log(v, 'upnext_added', `Up next: lined up ${job.id}: ${short(text, 120)}`, job);
    return job;
  }

  /**
   * A job that didn't send in another session, carried over by a handoff (routes/handoffs.ts moveUpNext): it stays failed
   * here, with why, so the jobs after it wait until the owner has looked (Try again or Delete), exactly as in the old list.
   * Never reachable from the window's routes. `byPerson`: the job was the person's in the old list, so it stays theirs here.
   */
  addFailed(v: SessionView, text: unknown, error: string, o: { byPerson?: boolean } = {}): UpNextJob {
    const now = this.now();
    const t = jobText(text);
    const file = this.listFile(v);
    const data = this.read(file);
    if (data.next > 999_999) throw httpError(409, "This session's Up next list has used up its job numbers.");
    const why = short(`Moved here by the handoff. In the session it came from: ${error.replace(CONTROL, '')}`, 1000);
    const job: UpNextJob = { id: `j${data.next++}`, text: t, addedAt: now, status: 'failed', paused: false, error: why, ...(o.byPerson ? { byPerson: true as const } : {}) };
    data.jobs.push(job);
    this.write(file, data);
    this.log(v, 'upnext_added', `Up next: ${job.id} moved here by the handoff (it didn't send in the old session): ${short(t, 120)}`, job);
    return job;
  }

  /** A job that hasn't gone yet (waiting or failed), for a change. */
  private pending(v: SessionView, jid: unknown) {
    const file = this.listFile(v);
    const data = this.read(file);
    const job = typeof jid === 'string' && JID.test(jid) ? data.jobs.find((j) => j.id === jid) : undefined;
    if (!job) throw httpError(404, "That job isn't in this session's Up next list.");
    if (job.status === 'sending' && this.inflight.get(file) === job.id) throw httpError(409, "That job is being typed into the session right now.");
    return { file, data, job };
  }

  /** Change a waiting job's text or what it waits for (`wait: null` clears it). */
  edit(v: SessionView, jid: unknown, body: { text?: unknown; wait?: unknown }): UpNextJob {
    const now = this.now();
    const { file, data, job } = this.pending(v, jid);
    if (job.status === 'sent') throw httpError(409, 'That job has already been sent.');
    if (body.text !== undefined) job.text = jobText(body.text);
    if (body.wait !== undefined) { const w = parseWait(body.wait, this.limits(v), now, v.account); if (w) job.wait = w; else delete job.wait; }
    job.editedAt = now;
    this.write(file, data);
    return job;
  }

  /** Move a waiting job to place `to` (0 first) among the jobs still to go; the sent ones keep their places. */
  move(v: SessionView, jid: unknown, to: unknown): UpNextJob {
    const { file, data, job } = this.pending(v, jid);
    if (job.status === 'sent') throw httpError(409, 'That job has already been sent.');
    if (!Number.isInteger(to)) throw httpError(400, 'to must be a place in the list (0 first).');
    const toGo = data.jobs.filter((j) => j.status !== 'sent');
    const slots = data.jobs.map((j, i) => (j.status !== 'sent' ? i : -1)).filter((i) => i >= 0);
    const order = toGo.filter((j) => j !== job);
    order.splice(Math.max(0, Math.min(order.length, to as number)), 0, job);
    slots.forEach((slot, k) => { data.jobs[slot] = order[k]; });
    this.write(file, data);
    return job;
  }

  pause(v: SessionView, jid: unknown, paused: unknown): UpNextJob {
    const { file, data, job } = this.pending(v, jid);
    if (job.status === 'sent') throw httpError(409, 'That job has already been sent.');
    if (typeof paused !== 'boolean') throw httpError(400, 'paused must be true or false.');
    job.paused = paused;
    delete job.pausedWhy; // his own pause or Resume, from now on
    if (!paused) { this.noteNotRunning(v, file, data); job.goAt = this.now(); } // let go now: it may go when the session runs, even if it isn't running yet
    this.write(file, data);
    return job;
  }

  /** A job that didn't send goes back to waiting (in its place). */
  retry(v: SessionView, jid: unknown): UpNextJob {
    const { file, data, job } = this.pending(v, jid);
    if (job.status !== 'failed' && job.status !== 'sending') throw httpError(409, "That job didn't fail.");
    job.status = 'waiting';
    delete job.error;
    this.noteNotRunning(v, file, data);
    job.goAt = this.now();
    this.write(file, data);
    return job;
  }

  remove(v: SessionView, jid: unknown): void {
    const { file, data, job } = this.pending(v, jid);
    data.jobs = data.jobs.filter((j) => j !== job);
    this.write(file, data);
  }

  /**
   * A job left 'sending' that this process isn't typing (an earlier CodeWorks was typing it when it stopped): it may or may
   * not have gone, so it is marked failed with RESTARTED, never typed again by itself. Done wherever the list is looked
   * at, the window included, so a session that no longer runs doesn't keep it 'sending' (its card would have no Delete).
   */
  private settleStale(v: SessionView, file: string, data: UpNextFile): boolean {
    const stale = data.jobs.filter((j) => j.status === 'sending' && this.inflight.get(file) !== j.id);
    if (!stale.length) return false;
    for (const j of stale) { j.status = 'failed'; j.error = RESTARTED; }
    this.write(file, data);
    for (const j of stale) this.log(v, 'upnext_failed', `Up next: ${j.id} may not have gone (CodeWorks restarted while typing it)`, j);
    return true;
  }

  /* ---------------- what the session reports ---------------- */

  /**
   * Every CodeWorks event: what is known of the session's turns (TurnState), a sent job's turn starting (the session's
   * next prompt) and really ending (the bridge's end-of-turn report for the main thread, which comes after every Stop
   * hook, so never at a Stop the bridge sends back), and a resumed session's old jobs pausing. Never throws (it runs
   * inside ingest).
   */
  onEvent(e: CwEvent): void {
    try {
      if (!e.session_id || e.host) return;
      const p = (isObj(e.payload) ? e.payload : {}) as Record<string, unknown>;
      const t = this.turnEntry(e.session_id);
      // Heard when it came (never later than now, whatever the event says).
      if (fromSession(e)) UpNext.later(t, 'heardAt', Math.min(e.ts, this.now()));
      if (e.agent === 'main' && (e.kind === 'stop' || e.kind === 'stop_failure' || waitingForInput(e))) UpNext.later(t, 'stopAt', e.ts);
      if (e.agent === 'main' && e.kind === 'stop_failure') UpNext.later(t, 'failAt', e.ts);
      if (e.agent === 'main' && e.kind === 'prompt') {
        UpNext.later(t, 'promptAt', e.ts);
        this.noteTurn(e.session_id, 'turnAt', e.ts);
      } else if (e.agent === 'main' && e.kind === 'usage' && p.source === 'mod') {
        UpNext.later(t, 'endAt', e.ts);
        this.noteTurn(e.session_id, 'endedAt', e.ts);
      } else if (e.kind === 'cw_session_failed') {
        UpNext.later(t, 'crashAt', e.ts);
      } else if (e.kind === 'cw_session_launch') {
        // A fresh Claude process (a Resume, a restart, a recovery after a crash) runs no turn: a prompt from before it no
        // longer holds. A prompt passed at launch still comes later, as its own event, and opens a turn.
        UpNext.later(t, 'launchAt', e.ts);
        this.launched(e.session_id);
        // Restart with Bypass relaunches the same session itself (payload.restart): not an end, so nothing pauses.
        if (typeof p.resume === 'string' && p.resume && p.restart !== true) this.resumed(e.session_id, e.ts);
      }
    } catch { /* never into ingest */ }
  }

  /** Hear every event from now on (start() does it). Returns its stop. */
  listen(): () => void {
    const on = (e: CwEvent) => this.onEvent(e);
    this.ctx.bus.on('event', on);
    return () => { this.ctx.bus.off('event', on); };
  }

  /** What was seen of the job being typed now, per file: saved on it once it is marked sent. */
  private seenWhileTyping = new Map<string, { turnAt?: number; endedAt?: number }>();

  /** The job sent last in this session's list gets its turn's start (`turnAt`) or end (`endedAt`, only after its start). */
  private noteTurn(sessionId: string, what: 'turnAt' | 'endedAt', ts: number) {
    const file = this.fileOf(this.ctx.sessions.get(sessionId));
    if (!file) return;
    if (this.inflight.get(file)) {
      const seen = this.seenWhileTyping.get(file) ?? {};
      if (what === 'turnAt' ? seen.turnAt === undefined : seen.turnAt !== undefined) seen[what] = ts;
      this.seenWhileTyping.set(file, seen);
      return;
    }
    const data = this.read(file);
    const last = lastSentJob(data.jobs);
    if (!last || ts < last.sentAt!) return;
    if (what === 'turnAt' && last.turnAt === undefined) last.turnAt = ts;
    else if (what === 'endedAt' && last.turnAt !== undefined && last.endedAt === undefined && ts >= last.turnAt) last.endedAt = ts;
    else return;
    this.write(file, data);
  }

  /** When the owner last let a job go. */
  private static goOf(j: UpNextJob): number { return j.goAt ?? j.addedAt; }

  /**
   * Pause (pausedWhy 'ended') every job still waiting that the owner let go before `before`; how many. One let go at that very
   * moment is his go-ahead for when the session runs again (add() notes the end at the moment it lines one up).
   */
  private static pauseBefore(data: UpNextFile, before: number): number {
    let n = 0;
    for (const j of data.jobs) {
      if (j.status !== 'waiting' || j.paused || UpNext.goOf(j) >= before) continue;
      j.paused = true;
      j.pausedWhy = 'ended';
      n++;
    }
    return n;
  }

  private notePaused(v: SessionView, n: number, why: string) {
    if (n) this.ctx.sessions.ingest({ ts: this.now(), session_id: v.id, project: v.project, agent: 'main', kind: 'upnext_paused', summary: `Up next: ${n === 1 ? '1 job' : `${n} jobs`} paused because the session ${why}`, payload: { count: n } });
  }

  /**
   * When this CodeWorks first saw each list's session not running (file → time), until it runs again. Kept for lists with
   * no jobs too (never written for them), so a job the owner lines up afterwards counts as let go after the end.
   */
  private endSeen = new Map<string, number>();

  /** The moment the end of this list's session was first seen: the one kept in the list, else this CodeWorks', else now. */
  private endMoment(file: string, data: UpNextFile): number {
    const at = data.endedSeen ?? this.endSeen.get(file) ?? this.now();
    this.endSeen.set(file, at);
    return at;
  }

  /** The owner lets a job go while the session isn't running: its end is noted first, so the job counts as let go after it. */
  private noteNotRunning(v: SessionView, file: string, data: UpNextFile) {
    if (!v.tmux || v.status === 'done' || v.status === 'failed') this.endMoment(file, data);
  }

  /**
   * The session ended: every job waiting for it that the owner let go before its end was first seen (`endMoment`: the moment
   * CodeWorks noticed, never an older time such as when its status last changed, so a job let go just before a crash is
   * paused too) is paused, so a later Resume of the conversation never types it by itself. A job he adds, resumes or
   * retries after that is his say-so: it goes once the session runs again. The moment is kept in the list (`endedSeen`)
   * until the session runs again. A session with no jobs gets no file.
   */
  private sessionEnded(v: SessionView, file: string): void {
    const data = this.read(file);
    const at = this.endMoment(file, data);
    if (!data.jobs.length) return;
    const n = UpNext.pauseBefore(data, at);
    if (!n && data.endedSeen === at) return;
    data.endedSeen = at;
    this.write(file, data);
    this.notePaused(v, n, 'ended');
  }

  /**
   * A conversation resumed (a new launch of it, not Restart with Bypass): its jobs let go before its end was seen pause,
   * and so do all of them let go before now when CodeWorks never saw it end (it was down then).
   */
  private resumed(sessionId: string, ts: number) {
    const v = this.ctx.sessions.get(sessionId);
    const file = this.fileOf(v);
    if (!v || !file) return;
    const data = this.read(file);
    const seen = data.endedSeen ?? this.endSeen.get(file);
    this.endSeen.delete(file);
    const n = UpNext.pauseBefore(data, seen ?? ts);
    if (!n && data.endedSeen === undefined) return;
    delete data.endedSeen;
    this.write(file, data);
    this.notePaused(v, n, 'was resumed');
  }

  /** The session runs (again): its end, if one was kept, is over. */
  private running(file: string) {
    this.endSeen.delete(file);
    const data = this.read(file);
    if (data.endedSeen === undefined) return;
    delete data.endedSeen;
    this.write(file, data);
  }

  /* ---------------- the watch ---------------- */

  /** Look at every session's queue once: pause the jobs of sessions that ended; send the next job of each that is free. */
  async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const now = this.now();
      const views = this.ctx.sessions.list();
      const live = new Set<string>();
      for (const v of views) { const f = v.tmux && v.status !== 'done' ? this.fileOf(v) : null; if (f) live.add(f); }
      // A list is a sleeping session's if any view of it is asleep (after a /clear the list is shared by an earlier view).
      const asleepView = new Map<string, SessionView>();
      for (const v of views) { const f = v.asleep && !v.tmux ? this.fileOf(v) : null; if (f && !live.has(f)) asleepView.set(f, v); }
      for (const v of views) {
        const file = this.fileOf(v);
        if (!file) continue;
        try {
          if (live.has(file)) {
            if (!v.tmux || v.status === 'done') continue; // an earlier view of a conversation that carries on (/clear)
            this.running(file);
            await this.checkOne(v, file);
          } else if (sleepingFor(asleepView.get(file) ?? v, () => this.dueToWake(asleepView.get(file) ?? v, file))) {
            // Asleep (features/sleep/): closed to free memory, not ended. Its jobs wait, and one that comes due wakes it first.
            continue;
          } else if (this.restartingFile(file)) {
            // Restart with Bypass: a pane of this list closed a moment ago and its session is starting again. Any view of
            // the list counts (after a /clear, the view from before shares it and has no pane).
            continue;
          } else if (!v.tmux || (v.status === 'done' && now - v.since >= ENDED_GRACE_MS)) {
            // Ended: no pane, or done for a while (a /clear passes through done; its new conversation keeps the list).
            this.sessionEnded(v, file);
          }
        } catch { /* one session's trouble never stops the others */ }
      }
    } finally { this.checking = false; }
  }

  /**
   * Park the fleet (features/park/): hold every other job waiting in this list (pausedWhy 'parked') so nothing runs right after the
   * park request; release() lets them go again. Returns how many were held. A job the person paused themselves stays as it is.
   */
  holdForPark(v: SessionView, exceptJid: string): number {
    const file = this.listFile(v);
    const data = this.read(file);
    let n = 0;
    for (const j of data.jobs) if (j.status === 'waiting' && !j.paused && j.id !== exceptJid) { j.paused = true; j.pausedWhy = 'parked'; n++; }
    if (n) this.write(file, data);
    return n;
  }

  /**
   * Let the jobs held by holdForPark go again; how many. Only those: a job paused by the person or by an end is not touched.
   * `ended`: the session was started or woken for this, or has ended: they stay paused, now as ended, so none is typed by itself
   * into a resumed conversation (the person presses Resume on each, as for any session that ended).
   */
  release(v: SessionView, ended = false): number {
    const file = this.listFile(v);
    const data = this.read(file);
    let n = 0;
    for (const j of data.jobs) {
      if (j.status !== 'waiting' || !j.paused || j.pausedWhy !== 'parked') continue;
      if (ended) { j.pausedWhy = 'ended'; n++; continue; }
      j.paused = false; delete j.pausedWhy; j.goAt = this.now(); n++;
    }
    if (n) this.write(file, data);
    return n;
  }

  /**
   * Is this job the person's own (lined up from their browser, or by a feature on their press: `byPerson`)? routes/upNext.ts asks it,
   * synchronously right before the change, so a caller that isn't proven to be the person can't change, pause, resume, retry, move
   * or delete it. A job that isn't in the list answers false (the change that follows then answers its own 404).
   */
  isPersonJob(v: SessionView, jid: unknown): boolean {
    if (typeof jid !== 'string' || !JID.test(jid)) return false;
    const file = this.listFile(v);
    return this.read(file).jobs.some((j) => j.id === jid && j.byPerson === true);
  }

  /** Take the person's mark off a job (a change to it did not come from the person's browser). Returns the job as it is now. */
  dropPerson(v: SessionView, jid: string): UpNextJob {
    const file = this.listFile(v);
    const data = this.read(file);
    const job = data.jobs.find((j) => j.id === jid);
    if (!job) throw httpError(404, 'No such job');
    // A park or Temp cleanup request that someone else changed is no longer that request, and no longer the person's.
    if (job.byPerson || job.park || job.tempCleanup) { delete job.byPerson; delete job.park; delete job.tempCleanup; this.write(file, data); }
    return job;
  }

  /**
   * For a sleeping session (features/sleep/upnext.ts): whether the next job could go now if the session were awake, and who
   * lined it up. Null for anything else: a job sending or failed, none waiting, a timed or reset wait not over, the fuel stop, a
   * handoff. It asks hold() itself, with the pane treated as present and the live-session facts (screen, turns, checklist)
   * left out, so a job set for 9 tomorrow does not wake a sleeper at once.
   */
  private dueToWake(v: SessionView, file: string): 'person' | 'other' | null {
    const jobs = this.read(file).jobs;
    const job = nextJob(jobs);
    if (!job) return null;
    const asIfAwake = { ...v, tmux: v.tmux ?? 'asleep', status: 'idle', hostDown: false } as SessionView;
    const h = hold({ v: asIfAwake, jobs, now: this.now(), unchecked: 0, limits: this.limits(v), fuel: fuelHold(this.ctx, v, true) });
    return h ? null : job.byPerson === true ? 'person' : 'other';
  }

  /** A session sharing this list file is being relaunched by Restart with Bypass right now. */
  private restartingFile(file: string): boolean {
    for (const id of this.ctx.sessions.restarting ?? []) if (this.fileOf(this.ctx.sessions.get(id)) === file) return true;
    return false;
  }

  /** One session: send its next job if it is free. */
  private async checkOne(v: SessionView, file: string): Promise<void> {
    if (this.inflight.has(file)) return;
    let data = this.read(file);
    if (!data.jobs.length) return;
    if (this.settleStale(v, file, data)) return;
    if (this.gate(v, data.jobs, this.now())) return;
    const tmux = v.tmux!;
    if (sessionLocks.has(tmux)) return; // something else is typing there: next look
    sessionLocks.add(tmux);
    this.inflight.set(file, '');
    try {
      const t = this.termOf(v);
      const screen = await t.screen(tmux);
      // Everything again, now that the screen is in hand: the session, the list and the owner may have moved on meanwhile.
      const cur = this.ctx.sessions.get(v.id) ?? v;
      data = this.read(file);
      const job = nextJob(data.jobs);
      if (!job || this.gate(cur, data.jobs, this.now())) return;
      // Its words were made when it was pressed: what they say about this session may no longer hold (services/tempList.ts).
      const veto = job.tempCleanup ? this.vetoTempCleanup?.(cur, job, this.now()) : null;
      if (veto) {
        data.jobs = data.jobs.filter((j) => j !== job);
        this.write(file, data);
        this.log(cur, 'upnext_dropped', `Up next: dropped the Temp cleanup request: ${veto}`, job);
        return;
      }
      const seen = screenHold(screen, job.id);
      if (seen) { this.screenHolds.set(file, { hold: seen, at: this.now() }); return; }
      this.screenHolds.delete(file);
      job.status = 'sending';
      this.seenWhileTyping.delete(file);
      this.inflight.set(file, job.id);
      this.write(file, data);
      // Its sent time is when the typing began: a turn that ends after it is this job's, however quickly it ran.
      const startedAt = this.now();
      let r: Awaited<ReturnType<typeof sendText>>;
      try {
        r = await sendText(t, tmux, job.text, { submit: true, dismiss: false, sleep: this.sleep });
      } catch { r = { ok: true, dismissed: false, sent: false }; } // the terminal failed mid-way: the text may be in the input line
      data = this.read(file);
      const after = data.jobs.find((j) => j.id === job.id);
      if (!after) return; // can't happen (a sending job can't be deleted), but never write a job back in
      if (!r.ok) { after.status = 'waiting'; this.write(file, data); return; } // nothing was typed: it waits on
      if (r.sent) {
        after.status = 'sent';
        after.sentAt = startedAt;
        // Its turn may have begun, or even ended, before the Enter was seen to go.
        const seen = this.seenWhileTyping.get(file);
        if (seen?.turnAt !== undefined) after.turnAt = seen.turnAt;
        if (seen?.turnAt !== undefined && seen.endedAt !== undefined) after.endedAt = seen.endedAt;
        this.write(file, data);
        this.log(cur, 'upnext_sent', `Up next sent ${after.id}: ${short(after.text, 120)}`, after);
      } else {
        after.status = 'failed';
        after.error = DIDNT_SEND;
        this.write(file, data);
        this.log(cur, 'upnext_failed', `Up next: ${after.id} didn't send`, after);
      }
    } finally {
      this.inflight.delete(file);
      this.seenWhileTyping.delete(file);
      sessionLocks.delete(tmux);
    }
  }

  /** Start the regular look (every 5 seconds) and hear the sessions' events. Returns its stop. */
  start(every = CHECK_EVERY_MS): () => void {
    const off = this.listen();
    this.interval = setInterval(() => { void this.check().catch(() => undefined); }, every);
    this.interval.unref();
    return () => { off(); if (this.interval) clearInterval(this.interval); this.interval = null; };
  }
}

const byCtx = new WeakMap<object, UpNext>();
/** This CodeWorks' Up next (one per ctx). The regular look starts with start(). */
export function upNext(ctx: Ctx, o?: UpNextOptions): UpNext {
  let u = byCtx.get(ctx);
  if (!u) { u = new UpNext(ctx, o); byCtx.set(ctx, u); }
  return u;
}
