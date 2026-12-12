import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../ctx.js';
import { STATE_DIR } from '../config.js';
import type { SessionView } from '../lib/state.js';
import { parseChecklist } from '../lib/checklist.js';
import {
  NO_SESSION_NOTE, REOPEN_NOTE, addResult, checkNote, handNote, refuseNote, reopenNote, handText, idlePrompt, listText, remindText, sentNote, stopText, summaryLine,
  updateResult, ownerActor, type WonActor, type WonCheck, type WonCheckTo, type WonCheckView, type WonFile, type WonGoneRow, type WonHanded, type WonLink,
  type WonList, type WonPlanListRow, type WonPlanRecord, type WonPlanRow, type WonSentState, type WonTask, type WonThreadEntry, type WonThreadKind,
  type WonWant, type WonWantKind,
} from '../lib/waitingOnYouText.js';
import { short } from '../lib/askClaudeText.js';
import { sessionProject } from '../routes/v2.js';
import { readRegularFile } from './boardWatcher.js';
import { scanRootsOf } from './projects.js';
import { makePrivateDir, projectFolderOf } from './sessions.js';
import { readPlain } from './waiting.js';
import { callerRefusal, launchFolder } from './bridgeCaller.js';
import { owner as ownerName, ownerPossessive } from '../lib/owner.js';

export type { WonCheck, WonCheckView, WonFile, WonGoneRow, WonLink, WonList, WonPlanListRow, WonPlanRecord, WonPlanRow, WonTask, WonThreadEntry, WonWant } from '../lib/waitingOnYouText.js';

/**
 * Waiting On You: per project, everything a session needs the owner to do himself (a sign-in, a purchase, a step on a
 * device or account, a decision, a prompt to paste into another session), each with its links, exact steps and a
 * plain-words explanation, plus the PLAN.md items and running sessions' checklist steps whose Who line names him.
 *
 * Claude adds and changes tasks only through the bridge mod's three tools (routes/waitingOnYou.ts, hook token). The owner's
 * buttons (Done, Explain more, Ask, Handle it for me, Refuse) set a "want" on a task, which goes to one session only, through
 * the same delivery as Ask Claude (services/askClaude.ts next() and stop() ask this service too): nothing is typed into
 * the terminal, a request is reminded until answered, and a turn can't end while one is open. The window's Check the
 * list button sets a check want on every open item, each for its own session; a session gets all
 * of its items in one request, and the window shows when each session has dealt with all of its own.
 *
 * The list is a JSON file in CodeWorks' own state folder (STATE_DIR/waiting-on-you, folder 0700, files 0600), named by a
 * hash of the project's real path, never in the project's .codeworks: a session can write there, and a forged "the owner
 * marked it done" (or a forged request from him) would reach Claude as his. Sessions on other boxes get nothing
 * either (their mod can't reach CodeWorks).
 */

export const WON_DIR = path.join(STATE_DIR, 'waiting-on-you');
export const MAX_TITLE = 200;
export const MAX_DETAILS = 20_000;
export const MAX_URLS = 20;
export const MAX_URL = 2048;
export const MAX_LABEL = 200;
export const MAX_STEPS = 50;
export const MAX_STEP = 2000;
/** The owner's Ask text. */
export const MAX_ASK = 4000;
export const MAX_ANSWER = 20_000;
/** Entries kept in one task's thread (the oldest go). */
export const MAX_THREAD = 200;
/** Characters kept in one thread, all entries together (the oldest go first): long answers can't fill the list. */
export const MAX_THREAD_CHARS = 400_000;
/** Open tasks per project: past this, Claude's add is refused. */
export const MAX_OPEN = 200;
/** Done tasks per project: past this, the oldest done go; and none is kept more than DONE_KEPT_MS after it was done. */
export const MAX_DONE = 100;
export const DONE_KEPT_MS = 30 * 24 * 3600_000;
/** Plan rows CodeWorks keeps asks and answers for, per project. */
export const MAX_PLAN_RECORDS = 500;
/**
 * A list file bigger than this reads as empty, so no save makes one: a save over it first lets go of the oldest thread
 * entries, then the oldest done tasks, until it fits.
 */
export const MAX_FILE = 8 * 1024 * 1024;
/**
 * Claude's own saves (add, update) must leave the list under this, letting go of old thread entries and done tasks the
 * same way, so what Claude wrote can never fill the file: the owner's buttons and the hand-overs always fit under MAX_FILE.
 */
export const MAX_FILE_CLAUDE = 6 * 1024 * 1024;
const MAX_PLAN_BYTES = 4 * 1024 * 1024;
const MAX_LIST_BYTES = 256 * 1024;
/** As Ask Claude's: an open request Claude was shown this long ago is shown again at its next step. */
export const REMIND_MS = 2 * 60_000;
/** A prompt's summary leaves out requests Claude was shown this recently. */
export const SUMMARY_QUIET_MS = 30_000;
/** An idle session is woken once more for an open request it was last shown this long ago. */
export const IDLE_RETRY_MS = 5 * 60_000;
/** The session's mod called in this recently: Claude is listening. */
export const CONNECTED_MS = 60_000;
export const CUT_NOTE = '\n\n[Cut at 20,000 characters.]';

export const notAProject = () => `Waiting On You works in sessions of a CodeWorks project; this session isn't in one (or runs on another box), so nothing was recorded. Tell ${ownerName()} in your reply instead.`;
export const noSession = () => `CodeWorks doesn't know this session, so nothing was recorded. Tell ${ownerName()} in your reply instead.`;
/** A session CodeWorks didn't start, or one that has ended: its id can't be used to change the owner's list. */
export const notRunning = () => `CodeWorks didn't start this session, or it isn't running on this box now, so nothing was recorded. Tell ${ownerName()} in your reply instead.`;
export const fullForClaude = () => `${ownerPossessive()} Waiting On You list for this project is full, so nothing was recorded. Tell them in your reply instead.`;
export const FULL = "This project's Waiting On You list is full, so CodeWorks couldn't save that. Tell Claude in the conversation instead.";

const TID = /^w\d{1,6}$/;
const PID = /^plan:[0-9a-f]{16}$/;
const SID = /^[0-9A-Za-z_-]{1,64}$/;
const THREAD_KINDS: readonly WonThreadKind[] = ['explain', 'ask', 'done', 'reopen', 'answer', 'update', 'check', 'handle', 'refuse', 'gone'];
const WANT_KINDS: readonly WonWantKind[] = ['explain', 'ask', 'done', 'check', 'handle', 'refuse'];
/** The wants that carry the owner's words (a refusal always does, as an Ask). */
const WORDED: readonly WonWantKind[] = ['ask', 'done', 'handle', 'refuse'];
/** The last Check the list and the plan rows it (or a hand-over) cleared show in the window for a day. */
export const CHECK_SHOWN_MS = 24 * 3600_000;
/** A plan row with a check or hand-over on it, missing from its file this long (on two reads), has left the list. */
export const GONE_AFTER_MS = 60_000;
/** The check items handed to a session at once: the next ones follow as it deals with these, so a long list never floods it. */
export const CHECK_BATCH = 15;
/** Items one Check the list may name (the open tasks and plan rows of a project together). */
const MAX_CHECK_IDS = MAX_OPEN + MAX_PLAN_RECORDS;
const WANT_TIMES = ['handedAt', 'remindedAt', 'idleRetryAt', 'missingAt'] as const;
/** The same characters submit.ts typeable() drops: C0 controls but line breaks and tabs, DEL, and C1. */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
/** Any control character at all (a file path never has one). */
const ANY_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const isTime = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const hex16 = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
/** The first n UTF-16 units of s, never splitting a character in two. */
const cutAt = (s: string, n: number) => { const t = s.slice(0, n); return /[\ud800-\udbff]$/.test(t) ? t.slice(0, -1) : t; };
const emptyFile = (project: string): WonFile => ({ v: 1, project, next: 1, tasks: [], plan: {} });

/** Add an entry to a thread, keeping its last 200 entries and at most 400,000 characters (the oldest go first). */
function pushEntry(thread: WonThreadEntry[], e: WonThreadEntry) {
  thread.push(e);
  trimThread(thread);
}
function trimThread(thread: WonThreadEntry[]) {
  if (thread.length > MAX_THREAD) thread.splice(0, thread.length - MAX_THREAD);
  let chars = thread.reduce((n, e) => n + e.text.length, 0);
  while (chars > MAX_THREAD_CHARS && thread.length > 1) chars -= thread.shift()!.text.length;
}

/**
 * Stored text: line breaks made \n, control characters dropped (C0 but \n and \t, DEL, C1), trimmed, and cut to `max`
 * (one line: every run of spaces and breaks one space, cut with "…"; otherwise cut with a note saying so). '' for a
 * non-string. Cleaning cleaned text changes nothing.
 */
export function cleanText(x: unknown, max: number, oneLine = false): string {
  if (typeof x !== 'string') return '';
  let t = x.replace(/\r\n?/g, '\n').replace(CONTROL, '');
  if (oneLine) t = t.replace(/\s+/g, ' ');
  t = t.trim();
  if (t.length <= max) return t;
  return oneLine ? `${cutAt(t, max - 1)}…` : `${cutAt(t, max - CUT_NOTE.length)}${CUT_NOTE}`;
}

/** One link as Claude gives it ("https://…", or {url, label}): http or https only, no user name or password in it. */
export function cleanLink(x: unknown): WonLink {
  const raw = typeof x === 'string' ? x : isObj(x) ? x.url : undefined;
  const s = cleanText(raw, MAX_URL + 1, true);
  if (!s) throw httpError(400, 'A link has no url.');
  let u: URL;
  try { u = new URL(s); } catch { throw httpError(400, `"${short(s, 100)}" isn't a web address; links must start with http:// or https://.`); }
  if (/\s/.test(s) || (u.protocol !== 'http:' && u.protocol !== 'https:')) throw httpError(400, `"${short(s, 100)}" isn't an http or https link; only those can go in links.`);
  if (u.username || u.password) throw httpError(400, `A link with a user name or password in it is refused: give the plain address, and tell ${ownerName()} where the login is.`);
  if (u.href.length > MAX_URL) throw httpError(400, `A link is too long (over ${MAX_URL.toLocaleString('en-US')} characters).`);
  const label = isObj(x) ? cleanText(x.label, MAX_LABEL, true) : '';
  return label ? { url: u.href, label } : { url: u.href };
}

/** The links Claude gives: up to 20, each one checked (one bad link refuses them all, saying which); duplicates dropped. */
export function cleanLinks(x: unknown): WonLink[] {
  if (x === undefined || x === null) return [];
  if (!Array.isArray(x)) throw httpError(400, 'urls must be a list of links.');
  if (x.length > MAX_URLS) throw httpError(400, `At most ${MAX_URLS} links per task.`);
  const out: WonLink[] = [];
  for (const l of x.map(cleanLink)) if (!out.some((o) => o.url === l.url)) out.push(l);
  return out;
}

/** The numbered steps Claude gives: up to 50, each cut at 2,000 characters; blank ones dropped. */
export function cleanSteps(x: unknown): string[] {
  if (x === undefined || x === null) return [];
  if (!Array.isArray(x)) throw httpError(400, 'steps must be a list of texts.');
  if (x.length > MAX_STEPS) throw httpError(400, `At most ${MAX_STEPS} steps per task.`);
  return x.map((s) => cleanText(s, MAX_STEP)).filter(Boolean);
}

function cleanThread(x: unknown): WonThreadEntry[] {
  if (!Array.isArray(x)) return [];
  const out: WonThreadEntry[] = [];
  for (const e of x) {
    if (!isObj(e) || (e.from !== ownerActor() && e.from !== 'claude') || !THREAD_KINDS.includes(e.kind as WonThreadKind) || !isTime(e.at)) continue;
    const text = cleanText(e.text, MAX_ANSWER);
    if (!text) continue;
    const entry: WonThreadEntry = { from: e.from, kind: e.kind as WonThreadKind, text, at: e.at };
    if (typeof e.sessionId === 'string' && SID.test(e.sessionId)) entry.sessionId = e.sessionId;
    out.push(entry);
  }
  trimThread(out);
  return out;
}

function cleanWant(x: unknown): WonWant | undefined {
  if (!isObj(x) || !WANT_KINDS.includes(x.kind as WonWantKind) || typeof x.sessionId !== 'string' || !SID.test(x.sessionId) || !isTime(x.at)) return undefined;
  const w: WonWant = { kind: x.kind as WonWantKind, sessionId: x.sessionId, at: x.at };
  const text = cleanText(x.text, MAX_ASK * 4);
  if ((w.kind === 'ask' || w.kind === 'refuse') && !text) return undefined;
  if (WORDED.includes(w.kind) && text) w.text = text;
  if (WORDED.includes(w.kind) && x.explain === true) w.explain = true;
  if (w.kind !== 'done' && x.done === true) w.done = true;
  for (const k of WANT_TIMES) if (isTime(x[k])) w[k] = x[k] as number;
  return w;
}

function cleanTask(x: unknown): WonTask | null {
  if (!isObj(x) || typeof x.id !== 'string' || !TID.test(x.id) || !isTime(x.addedAt) || !isTime(x.updatedAt)) return null;
  if (x.status !== 'open' && x.status !== 'done') return null;
  const title = cleanText(x.title, MAX_TITLE, true);
  const by = isObj(x.addedBy) ? x.addedBy : null;
  if (!title || !by || typeof by.sessionId !== 'string' || !SID.test(by.sessionId)) return null;
  const urls: WonLink[] = [];
  for (const l of Array.isArray(x.urls) ? x.urls.slice(0, MAX_URLS) : []) { try { urls.push(cleanLink(l)); } catch { /* dropped */ } }
  const steps = (Array.isArray(x.steps) ? x.steps.slice(0, MAX_STEPS) : []).map((s) => cleanText(s, MAX_STEP)).filter(Boolean);
  const tmux = cleanText(by.tmux, 64, true);
  const t: WonTask = {
    id: x.id, title, details: cleanText(x.details, MAX_DETAILS), urls, steps,
    addedBy: tmux ? { sessionId: by.sessionId, tmux } : { sessionId: by.sessionId },
    addedAt: x.addedAt, updatedAt: x.updatedAt, status: x.status, thread: cleanThread(x.thread),
  };
  if (t.status === 'done') {
    t.doneAt = isTime(x.doneAt) ? x.doneAt : t.updatedAt;
    if (x.doneBy === ownerActor() || x.doneBy === 'claude') t.doneBy = x.doneBy;
  }
  const want = cleanWant(x.want);
  if (want) t.want = want;
  return t;
}

function cleanPlanRecord(x: unknown): WonPlanRecord | null {
  if (!isObj(x) || (x.source !== 'plan' && x.source !== 'step') || !isTime(x.at)) return null;
  const title = cleanText(x.title, 300, true);
  const file = typeof x.file === 'string' && path.isAbsolute(x.file) && x.file.length <= 4096 && !ANY_CONTROL.test(x.file) ? x.file : '';
  if (!title || !file) return null;
  const r: WonPlanRecord = { title, file, source: x.source, at: x.at, thread: cleanThread(x.thread) };
  const want = cleanWant(x.want);
  if (want) r.want = want;
  const g = isObj(x.gone) ? x.gone : null;
  if (g && isTime(g.at) && (g.kind === 'check' || g.kind === 'handle' || g.kind === 'refuse') && typeof g.sessionId === 'string' && SID.test(g.sessionId)) r.gone = { at: g.at, kind: g.kind, sessionId: g.sessionId };
  return r;
}

const isId = (x: unknown): x is string => typeof x === 'string' && (TID.test(x) || PID.test(x));
/** The last Check the list as kept: a valid time, sessions with valid ids, item ids only; anything else is dropped. */
function cleanCheck(x: unknown): WonCheck | undefined {
  if (!isObj(x) || !isTime(x.at) || !Array.isArray(x.to)) return undefined;
  const ids = (y: unknown) => (Array.isArray(y) ? [...new Set(y.filter(isId))].slice(0, MAX_CHECK_IDS) : []);
  const to: WonCheckTo[] = [];
  for (const e of x.to.slice(0, 100)) {
    if (!isObj(e) || typeof e.sessionId !== 'string' || !SID.test(e.sessionId) || to.some((o) => o.sessionId === e.sessionId)) continue;
    const t: WonCheckTo = { sessionId: e.sessionId, ids: ids(e.ids) };
    if (isTime(e.reportedAt)) t.reportedAt = e.reportedAt;
    to.push(t);
  }
  return { at: x.at, to, none: ids(x.none), skipped: ids(x.skipped) };
}

/** The task or plan record an item id names in the list (null when there is none). */
function ownerIn(data: WonFile, id: string): { want?: WonWant } | null {
  if (TID.test(id)) return data.tasks.find((t) => t.id === id) ?? null;
  return Object.hasOwn(data.plan, id) ? data.plan[id] : null;
}
/** The items of a session's part of a check that still wait for it to deal with them. */
export function checkLeft(data: WonFile, to: WonCheckTo): string[] {
  return to.ids.filter((id) => { const w = ownerIn(data, id)?.want; return w?.kind === 'check' && w.sessionId === to.sessionId; });
}
/** A session's part of the last check is reported back the moment it has none of its items left. */
export function closeChecks(data: WonFile, now: number) {
  for (const to of data.check?.to ?? []) if (to.reportedAt === undefined && !checkLeft(data, to).length) to.reportedAt = now;
}

/**
 * A list file's contents, every field checked and every text cleaned again: anything not valid JSON of this shape (or
 * a file for another project) is an empty list; bad tasks are dropped.
 */
export function parseWonFile(raw: string, project: string): WonFile {
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return emptyFile(project); }
  if (!isObj(j) || j.v !== 1 || j.project !== project || !Array.isArray(j.tasks)) return emptyFile(project);
  const tasks: WonTask[] = [];
  for (const x of j.tasks) {
    const t = cleanTask(x);
    if (t && !tasks.some((o) => o.id === t.id)) tasks.push(t);
  }
  const plan: Record<string, WonPlanRecord> = {};
  if (isObj(j.plan)) {
    for (const [id, x] of Object.entries(j.plan)) {
      if (!PID.test(id)) continue;
      const r = cleanPlanRecord(x);
      if (r) plan[id] = r;
    }
  }
  const top = tasks.reduce((m, t) => Math.max(m, Number(t.id.slice(1))), 0);
  const next = Number.isInteger(j.next) && (j.next as number) >= 1 ? (j.next as number) : 1;
  const out: WonFile = { v: 1, project, next: Math.max(next, top + 1), tasks, plan };
  const check = cleanCheck(j.check);
  if (check) out.check = check;
  return out;
}

/**
 * What is kept: done tasks for 30 days after they were done and at most 100 of them (the newest), and plan rows' records
 * with a want, or touched in the last 30 days, at most 500 (the newest).
 */
export function prune(data: WonFile, now: number): WonFile {
  const done = data.tasks.filter((t) => t.status === 'done' && now - (t.doneAt ?? t.updatedAt) < DONE_KEPT_MS)
    .sort((a, b) => (b.doneAt ?? b.updatedAt) - (a.doneAt ?? a.updatedAt)).slice(0, MAX_DONE);
  data.tasks = data.tasks.filter((t) => t.status === 'open' || done.includes(t));
  const recs = Object.entries(data.plan).filter(([, r]) => r.want || now - r.at < DONE_KEPT_MS)
    .sort(([, a], [, b]) => Number(!!b.want) - Number(!!a.want) || b.at - a.at).slice(0, MAX_PLAN_RECORDS);
  data.plan = Object.fromEntries(recs);
  return data;
}

/**
 * The list as JSON of at most `limit` bytes: when it is bigger, the oldest thread entries go first (across tasks and plan
 * rows), then the oldest done tasks (those with nothing left to tell Claude first). Null if it still doesn't fit. Changes
 * `data` to match what it returns.
 */
export function fitted(data: WonFile, limit: number): string | null {
  for (;;) {
    const json = JSON.stringify(data);
    let over = Buffer.byteLength(json) - limit;
    if (over <= 0) return json;
    const threads = [...data.tasks.map((t) => t.thread), ...Object.values(data.plan).map((r) => r.thread)];
    const entries = threads.flatMap((th) => th.map((e) => ({ th, e }))).sort((a, b) => a.e.at - b.e.at);
    const gone = new Set<WonThreadEntry>();
    for (const { e } of entries) {
      if (over <= 0) break;
      gone.add(e);
      over -= Buffer.byteLength(JSON.stringify(e)) + 1;
    }
    for (const th of threads) { const kept = th.filter((e) => !gone.has(e)); th.splice(0, th.length, ...kept); }
    if (over > 0) {
      const done = data.tasks.filter((t) => t.status === 'done')
        .sort((a, b) => Number(!!a.want) - Number(!!b.want) || (a.doneAt ?? 0) - (b.doneAt ?? 0));
      const dropped = new Set<WonTask>();
      for (const t of done) {
        if (over <= 0) break;
        dropped.add(t);
        over -= Buffer.byteLength(JSON.stringify(t)) + 1;
      }
      data.tasks = data.tasks.filter((t) => !dropped.has(t));
      if (!gone.size && !dropped.size) return null; // nothing left to let go of
    }
  }
}

/** A folder reached through no link: lstat says folder, and its real path is its path. */
function realFolder(dir: string): boolean {
  try { return fs.lstatSync(dir).isDirectory() && fs.realpathSync(dir) === path.resolve(dir); } catch { return false; }
}

/** A task id as Claude may write it ("w3", "W3", "3", "#3"), a plan row's id, or null. */
export function normWonId(x: unknown): string | null {
  const s = (typeof x === 'string' ? x : typeof x === 'number' && Number.isInteger(x) ? String(x) : '').trim().toLowerCase().replace(/^#/, '');
  if (PID.test(s)) return s;
  const m = /^w?(\d{1,6})$/.exec(s);
  return m && Number(m[1]) > 0 ? `w${Number(m[1])}` : null;
}

/** Open tasks first, oldest first; then done ones, newest first. */
const ordered = (tasks: WonTask[]) => [
  ...tasks.filter((t) => t.status === 'open').sort((a, b) => a.addedAt - b.addedAt || Number(a.id.slice(1)) - Number(b.id.slice(1))),
  ...tasks.filter((t) => t.status === 'done').sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0)),
];

type Project = { name: string; path: string };
/** A want in a project's list, with what it is about: the task or plan record it hangs on. */
type Held = WonHanded & { owner: { want?: WonWant } };
type Reply = { context?: string; prompt?: string };
export type WonAction = 'done' | 'reopen' | 'explain' | 'ask' | 'handle' | 'refuse';
/** What Check the list answers: the check as the window shows it, and the line for the top of the window. */
export interface WonCheckResult { check: WonCheckView; note: string }
export interface WonActResult {
  task?: WonTask;
  plan?: { id: string; want?: WonWant; thread: WonThreadEntry[] };
  /** Where the owner's message went (none for Reopen). */
  sentTo?: { sessionId: string; label: string; state: WonSentState };
  /** The line for under the buttons. */
  note: string;
}

export class WaitingOnYou {
  /** The clock every decision reads (tests set it). */
  clock: () => number = Date.now;
  readonly dir: string;
  private cache = new Map<string, { mtimeMs: number; size: number; data: WonFile }>();
  /** When each session's mod last called in. */
  private lastSeen = new Map<string, number>();

  constructor(private ctx: Ctx, o: { dir?: string } = {}) {
    this.dir = path.resolve(o.dir ?? WON_DIR);
  }

  /** The list file of the project whose real path is `real`. */
  fileFor(real: string): string { return path.join(this.dir, `${hex16(real)}.json`); }

  /** The session's mod called in within the last minute (it calls every 15 s while Claude runs). */
  connected(sessionId: string, now = this.clock()): boolean {
    const at = this.lastSeen.get(sessionId);
    return at !== undefined && now - at < CONNECTED_MS;
  }

  private seen(sessionId: string, now: number) {
    this.lastSeen.set(sessionId, now);
    if (this.lastSeen.size > 1000) this.lastSeen.delete(this.lastSeen.keys().next().value as string);
  }

  /** The list of the project whose real path is `real`: empty when missing, a link, not a plain file, over 8 MB or not valid. */
  read(real: string, now = this.clock()): WonFile {
    const file = this.fileFor(real);
    let st: fs.Stats;
    try { st = fs.lstatSync(file); } catch { this.cache.delete(file); return emptyFile(real); }
    if (!st.isFile() || st.size > MAX_FILE || !realFolder(path.dirname(file))) return emptyFile(real);
    const c = this.cache.get(file);
    if (c && c.mtimeMs === st.mtimeMs && c.size === st.size) return prune(structuredClone(c.data), now);
    const buf = readRegularFile(file, MAX_FILE); // O_NOFOLLOW, one link only
    const data = buf ? parseWonFile(buf.toString('utf8'), real) : emptyFile(real);
    this.cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, data });
    return prune(structuredClone(data), now);
  }

  /**
   * Save: a new 0600 file renamed over the old one, never through a link, only in CodeWorks' own folder (kept 0700).
   * Claude's saves keep the list under MAX_FILE_CLAUDE, every other one under MAX_FILE (fitted()).
   */
  private write(data: WonFile, now: number, by: 'claude' | 'owner' = 'owner') {
    const file = this.fileFor(data.project);
    const dir = path.dirname(file);
    try { makePrivateDir(dir); } catch { /* reported just below */ }
    if (!realFolder(dir)) throw httpError(409, `CodeWorks can't save the Waiting On You list: ${dir} is a link, or not a folder.`);
    if ((fs.statSync(dir).mode & 0o777) !== 0o700) fs.chmodSync(dir, 0o700);
    closeChecks(data, now);
    const json = fitted(prune(data, now), by === 'claude' ? MAX_FILE_CLAUDE : MAX_FILE);
    if (json === null) throw httpError(413, by === 'claude' ? fullForClaude() : FULL);
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      try { fs.writeFileSync(fd, json); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, file);
    } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing left */ } throw e; }
    const after = fs.lstatSync(file);
    this.cache.set(file, { mtimeMs: after.mtimeMs, size: after.size, data: structuredClone(data) });
  }

  /** Logged on the timeline, under a session CodeWorks knows (an unknown id would make up a session): the windows reload on it. */
  private log(sessionIds: Array<string | undefined>, project: Project, kind: string, summary: string, tid: string, now: number) {
    const v = sessionIds.map((id) => (id ? this.ctx.sessions.get(id) : undefined)).find(Boolean);
    if (!v) return;
    this.ctx.sessions.ingest({ ts: now, session_id: v.id, project: v.project || project.name, agent: 'main', kind: `waiting_on_you_${kind}`, summary, payload: { tid, project: project.path } });
  }

  /* ---------------- which project ---------------- */

  /**
   * A session's project (routes/v2.ts sessionProject): the project folder holding the folder it was started in (its real
   * path, as resolveProjectDir gives it), or null for a session on another box, a folder session, or one outside every
   * project.
   */
  projectOf(v: SessionView | undefined): Project | null {
    // The folder it was started in, not where Claude has cd'd to since (every hook event moves v.cwd).
    return v ? sessionProject(this.ctx, v, launchFolder(v)) : null;
  }

  /**
   * The project the window names (an absolute path): a project folder itself, inside a project root.
   */
  resolveProject(dir: unknown): Project {
    if (typeof dir !== 'string' || !dir || dir.length > 4096 || dir.includes('\0') || !path.isAbsolute(dir)) throw httpError(400, 'Give the project folder (an absolute path).');
    let real: string;
    try { real = this.ctx.sessions.resolveProjectDir(dir); } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      throw httpError(code === 'ENOENT' ? 404 : 400, code === 'ENOENT' ? 'That project folder no longer exists.' : (e as Error).message);
    }
    const pf = projectFolderOf(real, scanRootsOf(this.ctx.settings.get()));
    let pr = '';
    try { pr = pf ? fs.realpathSync(pf.path) : ''; } catch { /* gone */ }
    if (!pf || pr !== real) throw httpError(400, "That folder isn't a project: Waiting On You is kept per project.");
    const p = { name: pf.name, path: real };
    return p;
  }

  /** The calling session and its project, for Claude's tools (refusals written for Claude). */
  private claudeProject(sessionId: string, now: number): { v: SessionView; project: Project } {
    const v = this.ctx.sessions.get(sessionId);
    // Every session shares the hook token: only a session CodeWorks started, running now on this box, is taken at its word.
    const why = callerRefusal(v);
    if (why === 'unknown' || !v) throw httpError(404, noSession());
    if (why === 'box') throw httpError(409, notAProject());
    if (why) throw httpError(403, notRunning());
    this.seen(v.id, now);
    const project = this.projectOf(v);
    if (!project) throw httpError(409, notAProject());
    return { v, project };
  }

  /* ---------------- the plan rows ---------------- */

  /**
   * The open PLAN.md (or docs/PLAN.md, when there is no PLAN.md) items and the open checklist steps of the project's
   * running sessions on this box whose Who line names the owner and not Claude (lib/checklist.ts), read as Home's Needs you
   * reads them (services/waiting.ts readPlain: no links, only inside the project's own folder).
   */
  planRows(project: Project): WonPlanRow[] {
    const rows: WonPlanRow[] = [];
    const add = (text: string, source: 'plan' | 'step', file: string, sessionId?: string) => {
      const count = new Map<string, number>();
      parseChecklist(text).steps.forEach((s, i) => {
        if (s.done || !s.waitsOnOwner) return;
        const k = (count.get(s.text) ?? 0) + 1;
        count.set(s.text, k);
        rows.push({ id: `plan:${hex16(`${file}\n${s.text}#${k}`)}`, source, text: s.text, file, ...(sessionId ? { sessionId } : {}), n: i + 1, claude: { ...s.claude } });
      });
    };
    for (const rel of ['PLAN.md', 'docs/PLAN.md']) {
      const file = path.join(project.path, rel);
      const plan = readPlain(file, MAX_PLAN_BYTES, project.path);
      if (!plan) continue;
      add(plan.text, 'plan', file);
      break;
    }
    for (const v of this.ctx.sessions.list()) {
      if (v.status === 'done' || !v.taskFile || !path.isAbsolute(v.taskFile) || this.projectOf(v)?.path !== project.path) continue;
      const task = readPlain(v.taskFile, MAX_LIST_BYTES, project.path);
      if (task) add(task.text, 'step', v.taskFile, v.id);
    }
    return rows;
  }

  /**
   * How many open items are this session's: tasks it added or that wait for it, and its own checklist steps naming the owner
   * (services/helperEnd.ts: a helper with one stays open). Other projects' lists are never read here: only
   * the session's own project's. `since`: its pane's name counts only for tasks from then on, as tmux names are used again.
   * `ids`: the conversations that count as this session (its own, and those before a /clear).
   */
  openFor(v: SessionView, since = 0, ids: string[] = [v.id], now = this.clock()): number {
    const project = this.projectOf(v);
    if (!project) return 0;
    const data = this.read(project.path, now);
    const tasks = data.tasks.filter((t) => t.status === 'open' && (ids.includes(t.addedBy.sessionId) || (!!v.tmux && t.addedBy.tmux === v.tmux && t.addedAt >= since) || (!!t.want && ids.includes(t.want.sessionId)))).length;
    const steps = this.planRows(project).filter((r) => r.sessionId === v.id || ids.includes(data.plan[r.id]?.want?.sessionId ?? '')).length;
    return tasks + steps;
  }

  /* ---------------- The owner (the Waiting On You window) ---------------- */

  list(dir: unknown, now = this.clock()): WonList {
    const project = this.resolveProject(dir);
    const data = this.read(project.path, now);
    const rows = this.planRows(project);
    // Reading the list never fails over this: a save that can't be made now is made at the next one.
    if (this.dropGone(data, now, rows)) { try { this.write(data, now); } catch (e) { console.error('Waiting On You: could not save:', (e as Error).message); } }
    const wants: Record<string, WonWant> = {};
    // Each plan row carries its own thread (the window reads p.thread); a change to it changes the hash.
    const plan: WonPlanListRow[] = rows.map((r) => {
      const rec = Object.hasOwn(data.plan, r.id) ? data.plan[r.id] : undefined;
      if (rec?.want) wants[r.id] = rec.want;
      return { ...r, thread: rec?.thread ?? [] };
    });
    const open = new Set(rows.map((r) => r.id));
    const gone: WonGoneRow[] = Object.entries(data.plan)
      .filter(([id, r]) => r.gone && now - r.gone.at < CHECK_SHOWN_MS && !open.has(id))
      .map(([id, r]) => ({ id, title: r.title, file: r.file, source: r.source, kind: r.gone!.kind, at: r.gone!.at, sessionId: r.gone!.sessionId, thread: r.thread }))
      .sort((a, b) => b.at - a.at);
    const check = data.check && now - data.check.at < CHECK_SHOWN_MS ? this.checkView(data, data.check, now) : undefined;
    const body = { project: project.path, tasks: ordered(data.tasks), plan, wants, ...(check ? { check } : {}), gone };
    return { ...body, hash: hex16(JSON.stringify(body)) };
  }

  /** The last check as the window shows it: each session's label, whether it runs, and how many of its items are left. */
  private checkView(data: WonFile, c: WonCheck, now: number): WonCheckView {
    return { ...c, to: c.to.map((t) => { const s = this.sent(t.sessionId, now); return { ...t, label: s.label, state: s.state, left: checkLeft(data, t).length }; }) };
  }

  /**
   * A Check the list, Handle it for me or refusal on a plan row ends when the row is no longer open in its file (the session
   * ticked it, reworded it, took the owner's name off its Who line, or its checklist's session ended). The first read that
   * misses it marks the want missing (it isn't put in front of Claude, nor holds a turn, while missing); a read that finds
   * it again clears that; one a minute or more later that still misses it lets the want go, and the record says so, for
   * the window's "Cleared" list (a file read mid-write, or a checklist briefly unreadable, never drops it). True when
   * anything changed. `rows`: the open rows.
   */
  private dropGone(data: WonFile, now: number, rows: WonPlanRow[]): boolean {
    const recs = Object.entries(data.plan).filter(([, r]) => r.want?.kind === 'check' || r.want?.kind === 'handle' || r.want?.kind === 'refuse');
    if (!recs.length) return false;
    const open = new Set(rows.map((r) => r.id));
    let changed = false;
    for (const [id, r] of recs) {
      const w = r.want!;
      if (open.has(id)) {
        if (w.missingAt !== undefined) { delete w.missingAt; changed = true; }
        continue;
      }
      if (w.missingAt === undefined) { w.missingAt = now; changed = true; continue; }
      if (now - w.missingAt < GONE_AFTER_MS) continue;
      r.gone = { at: now, kind: w.kind as 'check' | 'handle' | 'refuse', sessionId: w.sessionId };
      pushEntry(r.thread, { from: 'claude', kind: 'gone', text: 'It is no longer open in its file.', at: now });
      delete r.want;
      r.at = now;
      changed = true;
    }
    return changed;
  }

  /** The open tasks of the project whose real path is `real` (Home's Needs you). */
  openTasks(real: string, now = this.clock()): WonTask[] {
    return ordered(this.read(real, now).tasks).filter((t) => t.status === 'open');
  }

  /**
   * Who hears about a button: the session that added the task (or whose checklist the step is), while it runs here in
   * this project; else the session whose worksheet holds the window, when it is of this project and runs; else, when
   * that worksheet's session has ended, the most recently active running session of the project (a press is never
   * parked on a session that won't run again while one runs); else the worksheet's ended session, or for a task the one
   * that added it (it gets it when it runs again).
   */
  private targetOf(project: Project, preferred: string | undefined, worksheet: string | undefined): string | null {
    const ofProject = (v: SessionView | undefined) => (v && this.projectOf(v)?.path === project.path ? v : undefined);
    const byId = (id: string | undefined) => ofProject(id ? this.ctx.sessions.get(id) : undefined);
    const runs = (v: SessionView | undefined) => !!v && !callerRefusal(v);
    const p = byId(preferred);
    if (p && runs(p)) return p.id;
    const w = byId(worksheet);
    if (w && runs(w)) return w.id;
    if (w) {
      const other = this.ctx.sessions.list().filter((v) => runs(v) && !!ofProject(v)).sort((a, b) => b.lastEventAt - a.lastEventAt)[0];
      return other?.id ?? w.id;
    }
    return p?.id ?? preferred ?? null;
  }

  /**
   * Who takes a Check the list or Handle it for me: the session that added the item (or whose checklist the step is),
   * while it runs here in this project; else the session whose worksheet holds the window, when it is of this project
   * and runs; else the project's most recently active running session that the owner hasn't hidden (the first two are taken
   * even when hidden: the item is theirs, or the owner is working in it). Never an ended session:
   * these ask for work, and work parked on a session that may never run again would only look as if it were in hand.
   * Null when none runs (the window then says to start one).
   */
  private runningTarget(project: Project, preferred: string | undefined, worksheet: string | undefined): string | null {
    const ofProject = (v: SessionView | undefined) => (v && this.projectOf(v)?.path === project.path ? v : undefined);
    const runs = (v: SessionView | undefined): v is SessionView => !!v && !callerRefusal(v);
    for (const id of [preferred, worksheet]) {
      const v = ofProject(id ? this.ctx.sessions.get(id) : undefined);
      if (runs(v)) return v.id;
    }
    return this.ctx.sessions.list().filter((v) => runs(v) && !this.ctx.sessions.isHidden(v) && !!ofProject(v)).sort((a, b) => b.lastEventAt - a.lastEventAt)[0]?.id ?? null;
  }

  private sent(sessionId: string, now: number): { sessionId: string; label: string; state: WonSentState } {
    const v = this.ctx.sessions.get(sessionId);
    const label = v?.tmux || v?.name || `session ${sessionId.slice(0, 8)}`;
    // The same test as the bridge's (a turn that failed still runs: its next prompt sets it working again).
    const state: WonSentState = !v || callerRefusal(v) ? 'ended' : this.connected(v.id, now) ? 'live' : 'quiet';
    return { sessionId: v?.id ?? sessionId, label, state };
  }

  /**
   * One of the owner's buttons on a task or plan row: done (the task is done, and Claude is told once), reopen (open again;
   * Claude isn't told, except that a question or request for more Claude hadn't been shown before the Done still goes), explain (Claude is asked for a fuller explanation) or ask (the owner's question or details). A new
   * Ask while an earlier one waits joins it; Explain more while a request waits is refused (the window says so), unless
   * the session it waits for has ended and another of the project runs: then the request moves to that one. Nothing
   * Claude hasn't been told yet is lost to a later press: a Done on a plan row rides along with the Explain more or Ask
   * after it, and a question rides along with the Done after it.
   */
  act(dir: unknown, tid: unknown, action: WonAction, body: { session?: unknown; text?: unknown }, now = this.clock()): WonActResult {
    const project = this.resolveProject(dir);
    const id = typeof tid === 'string' ? tid.trim().toLowerCase() : '';
    const worksheet = typeof body.session === 'string' ? this.ctx.sessions.get(body.session.slice(0, 64))?.id : undefined;
    let text = '';
    if (action === 'ask' || action === 'refuse') {
      text = typeof body.text === 'string' ? body.text.replace(/\r\n?/g, '\n').replace(CONTROL, '').trim() : '';
      if (!text) throw httpError(400, action === 'refuse' ? 'Type why you refuse it, or what you want changed, first.' : 'Type your question or details first.');
      if (text.length > MAX_ASK) throw httpError(400, `That is too long (over ${MAX_ASK.toLocaleString('en-US')} characters).`);
    }
    const data = this.read(project.path, now);
    let owner: { want?: WonWant; thread: WonThreadEntry[] };
    let preferred: string | undefined;
    let task: WonTask | undefined;
    let rec: WonPlanRecord | undefined;
    if (TID.test(id)) {
      task = data.tasks.find((t) => t.id === id);
      if (!task) throw httpError(404, "That task isn't in this project's Waiting On You list.");
      owner = task;
      preferred = task.addedBy.sessionId;
    } else if (PID.test(id)) {
      const row = this.planRows(project).find((r) => r.id === id);
      if (!row) throw httpError(404, "That item is no longer open in the plan or a checklist (it may have been ticked).");
      if (action === 'reopen') throw httpError(400, 'A plan item is open again once it is unticked in its file.');
      rec = Object.hasOwn(data.plan, id) ? data.plan[id] : { title: row.text, file: row.file, source: row.source, at: now, thread: [] };
      rec.title = cleanText(row.text, 300, true);
      rec.file = row.file;
      rec.at = now;
      delete rec.gone;
      data.plan[id] = rec;
      owner = rec;
      preferred = row.sessionId;
    } else throw httpError(404, "That task isn't in this project's Waiting On You list.");

    const title = task?.title ?? rec!.title;
    const entry = (kind: WonThreadKind, t: string) => pushEntry(owner.thread, { from: ownerActor() as WonActor, kind, text: t, at: now });

    if (action === 'reopen') {
      if (task!.status === 'open') return { task, note: 'It is already open.' };
      task!.status = 'open';
      delete task!.doneAt; delete task!.doneBy;
      // A Done Claude hasn't been handed yet (a handed one is cleared at once): nothing to tell any more. A question (or
      // Explain more) that rode along with it is still unsaid, so it waits again as the request it was.
      const w = task!.want;
      if (w?.kind === 'done') {
        if (w.text) task!.want = { kind: 'ask', text: w.text, ...(w.explain ? { explain: true } : {}), sessionId: w.sessionId, at: w.at };
        else if (w.explain) task!.want = { kind: 'explain', sessionId: w.sessionId, at: w.at };
        else delete task!.want;
      }
      task!.updatedAt = now;
      entry('reopen', `${ownerName()} reopened it.`);
      this.write(data, now);
      this.log([task!.addedBy.sessionId, worksheet], project, 'reopened', `Reopened ${id} in Waiting On You: ${short(title, 100)}`, id, now);
      const still = task!.want;
      if (!still) return { task, note: REOPEN_NOTE };
      const sentTo = this.sent(still.sessionId, now);
      return { task, sentTo, note: reopenNote(sentTo.state, sentTo.label, still.kind === 'ask' ? 'question' : 'request for a fuller explanation') };
    }

    if (action === 'done' && task?.status === 'done') {
      const to = task.want?.sessionId;
      return { task, ...(to ? { sentTo: this.sent(to, now) } : {}), note: 'It is already marked done.' };
    }
    const prior = owner.want;
    // A check is list upkeep, not a request the owner waits on an answer to: any other button takes its place.
    const open = prior && prior.kind !== 'done' && prior.kind !== 'check' ? prior : undefined;
    if (task?.status === 'done' && action !== 'done') throw httpError(409, 'That task is done. Reopen it first.');

    /** The running session already reworking a refusal of it, if any: what comes after goes to the same one. */
    const reworking = open?.kind === 'refuse' && this.sent(open.sessionId, now).state !== 'ended' ? open.sessionId : undefined;

    if (action === 'handle') {
      // Only a running session takes work: never parked on an ended one (the window says to start one).
      const target = reworking ?? this.runningTarget(project, preferred, worksheet);
      if (open?.kind === 'handle') {
        const was = this.sent(open.sessionId, now);
        if (was.state !== 'ended' || !target || target === open.sessionId) {
          throw httpError(409, `It is already handed to Claude in ${was.label}${was.state === 'ended' ? ", which isn't running (no other session of this project is running to take it)" : ''}. What Claude did, or why it needs you, shows here when it comes.`);
        }
      }
      if (!target) throw httpError(409, NO_SESSION_NOTE);
      const want: WonWant = { kind: 'handle', sessionId: target, at: now };
      // What the owner asked before and Claude hasn't answered goes along with it, so it isn't dropped.
      if ((open?.kind === 'ask' || open?.kind === 'handle' || open?.kind === 'refuse') && open.text) want.text = open.text;
      if (open?.kind === 'explain' || open?.explain) want.explain = true;
      if (prior?.kind === 'done' || prior?.done) want.done = true;
      owner.want = want;
      entry('handle', `${ownerName()} asked Claude to handle it.`);
      if (task) task.updatedAt = now;
      this.write(data, now);
      this.log([target, worksheet], project, 'handle', `Handed ${id} to Claude (Waiting On You): ${short(title, 100)}`, id, now);
      const sentTo = this.sent(target, now);
      return { ...(task ? { task } : { plan: { id, want, thread: rec!.thread } }), sentTo, note: handNote(sentTo.state, sentTo.label) };
    }

    if (action === 'refuse') {
      // The owner turns it down, saying why or what to change: it stays in the list, marked refused, until its
      // session rewrites it as asked or closes it with a one-line reason. That is work, as Handle it for me: it goes to
      // the running session already holding a request on it (a question, a hand-over, an earlier refusal), so two sessions
      // never work one item, else to runningTarget, never to an ended session (the window keeps his words in the box and
      // says to start one).
      const busyWith = open && this.sent(open.sessionId, now).state !== 'ended' ? open.sessionId : undefined;
      const target = busyWith ?? this.runningTarget(project, preferred, worksheet);
      if (!target) throw httpError(409, NO_SESSION_NOTE);
      // What he said before and Claude hasn't answered (a question, an earlier refusal) goes along with it.
      const before = open?.kind === 'ask' || open?.kind === 'handle' || open?.kind === 'refuse' ? open.text : undefined;
      const want: WonWant = { kind: 'refuse', sessionId: target, at: now, text: before ? `${before}\n\n${text}` : text };
      if (want.text!.length > MAX_ASK * 4) throw httpError(409, `Claude hasn't dealt with what you already sent about ${id}. Wait for it before adding more.`);
      if (open?.kind === 'explain' || open?.explain) want.explain = true;
      if (prior?.kind === 'done' || prior?.done) want.done = true;
      owner.want = want;
      entry('refuse', text);
      if (task) task.updatedAt = now;
      this.write(data, now);
      this.log([target, worksheet], project, 'refuse', `Refused ${id} in Waiting On You: ${short(title, 100)}`, id, now);
      const sentTo = this.sent(target, now);
      return { ...(task ? { task } : { plan: { id, want, thread: rec!.thread } }), sentTo, note: refuseNote(sentTo.state, sentTo.label, !task) };
    }

    let target = this.targetOf(project, preferred, worksheet);
    if ((open?.kind === 'handle' || open?.kind === 'refuse') && (action === 'ask' || action === 'done')) {
      // A hand-over or refusal is work under way: what the owner adds, or his Done, goes to the session doing it while it runs, else to
      // a running one (never parked on an ended session, never handed to a second session while the first one works).
      const was = this.sent(open.sessionId, now);
      const to = was.state !== 'ended' ? open.sessionId : this.runningTarget(project, preferred, worksheet);
      if (to) target = to;
      else if (action === 'ask') throw httpError(409, NO_SESSION_NOTE);
    }
    if (action === 'explain' && open) {
      // Refused while the session it waits for can still answer; moved when that one has ended and another one runs.
      const was = this.sent(open.sessionId, now);
      const moves = was.state === 'ended' && !!target && target !== open.sessionId && this.sent(target, now).state !== 'ended';
      if (!moves) throw httpError(409, `Claude hasn't answered your last request about ${id} yet: it waits for ${was.label}${was.state === 'ended' ? ", which isn't running (no other session of this project is running to take it)" : ''}. Its answer shows here when it comes.`);
    }
    if (!target) throw httpError(409, 'No session of this project is running to tell. Start one, and open this window in it.');
    const want: WonWant = { kind: action, sessionId: target, at: now };
    if (action === 'explain' && open) {
      // The waiting request, moved to the session that runs now, and handed to it afresh.
      want.kind = open.kind;
      if (open.text) want.text = open.text;
      if (open.kind === 'ask' || open.kind === 'handle' || open.kind === 'refuse') want.explain = true;
    }
    if (action === 'ask') {
      // Joined to a request still waiting, so neither is lost (words sent after a Handle it for me or a refusal go along with it).
      const before = open?.kind === 'ask' || open?.kind === 'handle' || open?.kind === 'refuse' ? open.text : undefined;
      want.text = before ? `${before}\n\n${text}` : text;
      if (want.text.length > MAX_ASK * 4) throw httpError(409, `Claude hasn't answered what you already sent about ${id}. Wait for its answer before adding more.`);
      if (open?.kind === 'explain' || open?.explain) want.explain = true;
      if (open?.kind === 'handle' || open?.kind === 'refuse') want.kind = open.kind;
    }
    // A done want is always one Claude hasn't been told yet (it is cleared once handed over): on a plan row it rides along.
    if (action !== 'done' && (prior?.kind === 'done' || prior?.done)) want.done = true;
    if (action === 'done') {
      // A question Claude hasn't been shown rides along with the Done, so it isn't dropped without a word.
      const unsaid = (prior?.kind === 'ask' || prior?.kind === 'handle' || prior?.kind === 'refuse') && prior.handedAt === undefined ? prior.text : prior?.kind === 'done' ? prior.text : undefined;
      if (unsaid) want.text = unsaid;
      // So does an Explain more Claude hasn't been shown (alone, or with that question): kept for a Reopen to restore.
      const unsaidMore = prior?.kind === 'done' ? prior.explain : prior?.handedAt === undefined && (prior?.kind === 'explain' || ((prior?.kind === 'ask' || prior?.kind === 'handle' || prior?.kind === 'refuse') && prior.explain));
      if (unsaidMore) want.explain = true;
    }
    owner.want = want;
    if (action === 'done') {
      if (task) Object.assign(task, { status: 'done', doneAt: now, doneBy: ownerActor() as WonActor });
      entry('done', `${ownerName()} marked it done.`);
    } else if (action === 'explain') entry('explain', `${ownerName()} asked for a fuller explanation.`);
    else entry('ask', text);
    if (task) task.updatedAt = now;
    this.write(data, now);
    const kind = action === 'done' ? 'done' : action;
    const said = action === 'done' ? `Marked ${id} done` : action === 'explain' ? `Asked for more on ${id}` : `Asked about ${id}: ${short(text, 100)}`;
    this.log([target, worksheet], project, kind, `${said} (Waiting On You): ${short(title, 100)}`, id, now);
    const sentTo = this.sent(target, now);
    return { ...(task ? { task } : { plan: { id, ...(rec!.want ? { want: rec!.want } : {}), thread: rec!.thread } }), sentTo, note: sentNote(sentTo.state, sentTo.label, action) };
  }

  /**
   * Check the list (the window's button): every open task and plan row goes to its session (runningTarget) as a check,
   * so that session closes what's stale, does what it can itself and makes the rest complete. A session gets all of its
   * items in one request (they are handed over together, beside its other wants). An item that already waits for
   * Claude's answer to the owner's Explain more, Ask or Handle it for me is left as it is (skipped); one whose check still
   * waits on the same running session isn't sent twice; one no running session can take isn't sent (none).
   */
  check(dir: unknown, body: { session?: unknown }, now = this.clock()): WonCheckResult {
    const project = this.resolveProject(dir);
    const worksheet = typeof body.session === 'string' ? this.ctx.sessions.get(body.session.slice(0, 64))?.id : undefined;
    const data = this.read(project.path, now);
    const rows = this.planRows(project);
    let changed = this.dropGone(data, now, rows);
    type Item = { id: string; title: string; preferred?: string; owner: { want?: WonWant; thread: WonThreadEntry[] }; task?: WonTask; row?: WonPlanRow };
    const items: Item[] = [];
    for (const t of ordered(data.tasks)) if (t.status === 'open') items.push({ id: t.id, title: t.title, preferred: t.addedBy.sessionId, owner: t, task: t });
    for (const r of rows) {
      const rec = Object.hasOwn(data.plan, r.id) ? data.plan[r.id] : { title: cleanText(r.text, 300, true), file: r.file, source: r.source, at: now, thread: [] };
      items.push({ id: r.id, title: rec.title, preferred: r.sessionId, owner: rec, row: r });
    }
    if (!items.length) {
      if (changed) this.write(data, now);
      throw httpError(409, 'Nothing to check: nothing is open in this list.');
    }
    const to = new Map<string, string[]>();
    const none: string[] = [];
    const skipped: string[] = [];
    for (const it of items) {
      const prior = it.owner.want;
      if (prior && prior.kind !== 'done' && prior.kind !== 'check') { skipped.push(it.id); continue; }
      // A check still with a running session stays with it: never handed to a second one while the first works on it.
      const target = prior?.kind === 'check' && this.sent(prior.sessionId, now).state !== 'ended' ? prior.sessionId : this.runningTarget(project, it.preferred, worksheet);
      if (!target) { none.push(it.id); continue; }
      if (!(prior?.kind === 'check' && prior.sessionId === target)) {
        const want: WonWant = { kind: 'check', sessionId: target, at: now };
        // A Done on a plan row that Claude hasn't been told yet rides along.
        if (prior?.kind === 'done' || prior?.done) want.done = true;
        it.owner.want = want;
        pushEntry(it.owner.thread, { from: ownerActor() as WonActor, kind: 'check', text: `${ownerName()} pressed Check the list.`, at: now });
        if (it.task) it.task.updatedAt = now;
        if (it.row) {
          const rec = it.owner as WonPlanRecord;
          rec.title = cleanText(it.row.text, 300, true);
          rec.file = it.row.file;
          rec.at = now;
          delete rec.gone;
          data.plan[it.id] = rec;
        }
        changed = true;
      }
      to.set(target, [...(to.get(target) ?? []), it.id]);
    }
    if (!to.size) {
      if (changed) this.write(data, now);
      throw httpError(409, none.length ? checkNote([], none.length, skipped.length) : 'Nothing new to check: every item already waits for Claude to answer your earlier request.');
    }
    data.check = { at: now, to: [...to].map(([sessionId, ids]) => ({ sessionId, ids })), none, skipped };
    this.write(data, now);
    for (const [sid, ids] of to) this.log([sid, worksheet], project, 'check', `Check the list: ${ids.length} item${ids.length === 1 ? '' : 's'} to go through (Waiting On You)`, ids[0], now);
    const view = this.checkView(data, data.check, now);
    return { check: view, note: checkNote(view.to.map((t) => ({ label: t.label, n: t.ids.length, state: t.state })), none.length, skipped.length) };
  }

  /* ---------------- Claude (the codeworks-bridge mod's tools) ---------------- */

  /** waiting_on_you_add: a new task in the calling session's project. */
  add(sessionId: string, b: Record<string, unknown>, now = this.clock()): { task: WonTask; text: string } {
    const { v, project } = this.claudeProject(sessionId, now);
    const title = cleanText(b.title, MAX_TITLE, true);
    if (!title) throw httpError(400, 'Give the task a one-line title; nothing was added.');
    const details = cleanText(b.details, MAX_DETAILS);
    if (!details) throw httpError(400, `Give the details (what ${ownerName()} has to do and why, in plain words); nothing was added.`);
    const urls = cleanLinks(b.urls);
    const steps = cleanSteps(b.steps);
    const data = this.read(project.path, now);
    const open = data.tasks.filter((t) => t.status === 'open');
    if (open.length >= MAX_OPEN) throw httpError(409, `${MAX_OPEN} tasks are already open in ${ownerPossessive()} Waiting On You window, so nothing was added. Tell them in your reply instead.`);
    const same = open.find((t) => t.title.toLowerCase() === title.toLowerCase());
    if (same) throw httpError(409, `${same.id} already has that title in ${ownerPossessive()} Waiting On You window, so nothing was added. Change it with waiting_on_you_update ({"id": "${same.id}", ...}) instead.`);
    if (data.next > 999_999) throw httpError(409, "This project's Waiting On You list has used up its task numbers.");
    const task: WonTask = {
      id: `w${data.next}`, title, details, urls, steps,
      addedBy: v.tmux ? { sessionId: v.id, tmux: v.tmux } : { sessionId: v.id },
      addedAt: now, updatedAt: now, status: 'open', thread: [],
    };
    data.next++;
    data.tasks.push(task);
    this.write(data, now, 'claude');
    this.log([v.id], project, 'added', `Added ${task.id} to Waiting On You: ${short(title, 120)}`, task.id, now);
    return { task, text: addResult(task.id) };
  }

  /**
   * waiting_on_you_update: Claude's answer (shown in the task's thread; it settles the owner's open Explain more or Ask),
   * new title / details / links / steps, or done. A plan row takes only an answer.
   */
  update(sessionId: string, b: Record<string, unknown>, now = this.clock()): { text: string } {
    const { v, project } = this.claudeProject(sessionId, now);
    const id = normWonId(b.id);
    const data = this.read(project.path, now);
    const answer = cleanText(b.answer, MAX_ANSWER);
    const fieldsGiven = (['title', 'details', 'urls', 'steps'] as const).filter((k) => b[k] !== undefined && b[k] !== null);
    const done = b.done === true;
    const known = () => {
      const ids = data.tasks.filter((t) => t.status === 'open').map((t) => t.id);
      return ids.length ? ` Open: ${ids.join(', ')}.` : '';
    };
    // The owner's open Explain more or Ask is settled only by the session it was handed to: another session's answer shows in
    // the thread, and the request stays open for that one (which is reminded until it answers). This keeps honest
    // mistakes out; it can't stop a running session that claims another running session's id (bridgeCaller.ts).
    // What settles it: an answer, or closing the task; a check also by a change to the task (it was made complete). A
    // refusal of a task only by a change (it was rewritten as he asked) or closing it: an answer alone leaves it marked
    // refused, and the reply says so (`refused`). A refusal of a plan row, which is changed in its own file, by an answer.
    let waitsFor: string | undefined;
    let refused = false;
    const settle = (owner: { want?: WonWant }, did: { answer: boolean; changed: boolean; closing: boolean; plan?: boolean }) => {
      const w = owner.want;
      if (!w || w.kind === 'done') return;
      // A refusal whose words (or words joined to it since) Claude hasn't been handed yet is never settled by a rewrite or
      // an answer made without them: it is handed at the next step with all of them. Closing the task still ends it.
      const unseen = w.kind === 'refuse' && w.handedAt === undefined && !did.closing;
      const settles = unseen ? false : w.kind === 'refuse' ? did.closing || did.changed || (!!did.plan && did.answer) : did.answer || did.closing || (w.kind === 'check' && did.changed);
      if (!settles) { if (w.kind === 'refuse' && w.sessionId === v.id) refused = true; return; }
      // A task closed is closed: a check, hand-over or refusal on it has nothing left to ask of any session.
      if (w.sessionId === v.id || (did.closing && (w.kind === 'check' || w.kind === 'handle' || w.kind === 'refuse'))) { delete owner.want; return; }
      waitsFor = this.sent(w.sessionId, now).label;
    };
    const said = (thread: WonThreadEntry[], kind: WonThreadKind, text: string) => pushEntry(thread, { from: 'claude', kind, text, at: now, sessionId: v.id });

    if (id && PID.test(id)) {
      if (fieldsGiven.length || done) throw httpError(400, 'A plan or checklist item takes only an answer here; tick it or change it in its own file.');
      if (!answer) throw httpError(400, 'The answer is empty; nothing was recorded.');
      let rec = Object.hasOwn(data.plan, id) ? data.plan[id] : undefined;
      if (!rec) {
        const row = this.planRows(project).find((r) => r.id === id);
        if (!row) throw httpError(404, `There is no "${id}" in this project's Waiting On You window.`);
        rec = { title: cleanText(row.text, 300, true), file: row.file, source: row.source, at: now, thread: [] };
        data.plan[id] = rec;
      }
      said(rec.thread, 'answer', answer);
      settle(rec, { answer: true, changed: false, closing: false, plan: true });
      rec.at = now;
      this.write(data, now, 'claude');
      this.log([v.id], project, 'answered', `Claude answered ${id} (Waiting On You): ${short(rec.title, 100)}`, id, now);
      return { text: updateResult(id, { answer: true, fields: [], done: false, waitsFor }) };
    }

    const task = id ? data.tasks.find((t) => t.id === id) : undefined;
    if (!task) throw httpError(404, `There is no task "${id ?? short(String(b.id ?? ''), 40)}" in this project's Waiting On You window.${known()}`);
    if (!answer && !fieldsGiven.length && !done) throw httpError(400, 'Nothing to change: give an answer, a new title, details, urls or steps, or done: true.');
    const next: Partial<Pick<WonTask, 'title' | 'details' | 'urls' | 'steps'>> = {};
    if (b.title !== undefined && b.title !== null) {
      next.title = cleanText(b.title, MAX_TITLE, true);
      if (!next.title) throw httpError(400, 'The new title is empty; nothing was changed.');
    }
    if (b.details !== undefined && b.details !== null) {
      next.details = cleanText(b.details, MAX_DETAILS);
      if (!next.details) throw httpError(400, 'The new details are empty; nothing was changed.');
    }
    if (b.urls !== undefined && b.urls !== null) next.urls = cleanLinks(b.urls);
    if (b.steps !== undefined && b.steps !== null) next.steps = cleanSteps(b.steps);
    const words: Record<string, string> = { title: 'title', details: 'details', urls: 'links', steps: 'steps' };
    const changed = fieldsGiven.map((k) => words[k]);
    if (answer) said(task.thread, 'answer', answer);
    if (changed.length) { Object.assign(task, next); said(task.thread, 'update', `Claude changed the ${changed.join(', ')}.`); }
    const closing = done && task.status === 'open';
    if (closing) {
      Object.assign(task, { status: 'done', doneAt: now, doneBy: 'claude' as WonActor });
      said(task.thread, 'done', 'Claude marked it done.');
    }
    // An answer, or closing the task, settles the owner's open request (a check, any change too): from the session it went to only.
    settle(task, { answer: !!answer, changed: changed.length > 0, closing });
    task.updatedAt = now;
    this.write(data, now, 'claude');
    const t = short(task.title, 100);
    if (answer) this.log([v.id], project, 'answered', `Claude answered ${task.id} (Waiting On You): ${t}`, task.id, now);
    if (changed.length) this.log([v.id], project, 'updated', `Claude changed the ${changed.join(', ')} of ${task.id} (Waiting On You): ${t}`, task.id, now);
    if (closing) this.log([v.id], project, 'done', `Claude marked ${task.id} done (Waiting On You): ${t}`, task.id, now);
    return { text: updateResult(task.id, { answer: !!answer, fields: changed, done: task.status === 'done', waitsFor, refused }) };
  }

  /** waiting_on_you_list: what is open in the calling session's project. */
  listForClaude(sessionId: string, now = this.clock()): { text: string } {
    const { v, project } = this.claudeProject(sessionId, now);
    return { text: listText(this.openTasks(project.path, now), this.planRows(project), v.id) };
  }

  /* ---------------- delivery (through Ask Claude's next() and stop()) ---------------- */

  /**
   * The wants in this project's list that go to this session, with what each is about: not a plan row's that is missing
   * from its file just now, and no more check items than CHECK_BATCH, counting those already handed over (the rest follow).
   */
  private held(data: WonFile, sessionId: string): Held[] {
    const out: Held[] = [];
    for (const t of ordered(data.tasks)) {
      if (t.want?.sessionId === sessionId) out.push({ id: t.id, title: t.title, want: t.want, owner: t, details: t.details, steps: t.steps, urls: t.urls });
    }
    for (const [id, r] of Object.entries(data.plan)) if (r.want?.sessionId === sessionId && r.want.missingAt === undefined) out.push({ id, title: r.title, want: r.want, file: r.file, owner: r });
    // Items already handed over count toward the batch, so the next ones come only as these are dealt with.
    let room = CHECK_BATCH - out.filter((h) => h.want.kind === 'check' && h.want.handedAt !== undefined).length;
    return out.filter((h) => h.want.kind !== 'check' || h.want.handedAt !== undefined || room-- > 0);
  }

  /** The list a session's wants are in: its own project's (the only list that can name it), when it has one. */
  private deliveryList(sessionId: string, now: number): { v: SessionView; data: WonFile } | null {
    const v = this.ctx.sessions.get(sessionId);
    // Never marked handed to a session that can't be listening: one CodeWorks didn't start, one that ended, one on a box.
    if (!v || callerRefusal(v)) return null;
    this.seen(v.id, now);
    const project = this.projectOf(v);
    if (!project || !fs.existsSync(this.fileFor(project.path))) return null;
    const data = this.read(project.path, now);
    // A plan row ticked or reworded since its check or hand-over: nothing is left to ask about it.
    if (Object.values(data.plan).some((r) => r.want?.sessionId === v.id && (r.want.kind === 'check' || r.want.kind === 'handle' || r.want.kind === 'refuse'))
      && this.dropGone(data, now, this.planRows(project))) this.write(data, now);
    return { v, data };
  }

  /**
   * Put wants in front of Claude: the first time is the hand-over; a done note is then cleared (it is said once), and so
   * is a Done riding along with a request.
   */
  private hand(shown: Held[], now: number) {
    for (const h of shown) {
      if (h.want.kind === 'done') { delete h.owner.want; continue; }
      h.want.handedAt ??= now;
      h.want.remindedAt = now;
      delete h.want.done;
    }
  }

  /**
   * What to put in front of Claude now, beside Ask Claude's: 'tool' (after each main-thread step) new wants in full and
   * a reminder of open requests last shown 2 minutes ago or more; 'prompt' new wants in full and a line on the requests
   * not shown in the last 30 s; 'idle' (every 15 s, only when the session is idle in CodeWorks) a prompt for new wants,
   * or once for an open request last shown 5 minutes ago or more.
   */
  next(sessionId: string, at: 'tool' | 'prompt' | 'idle', now = this.clock()): Reply {
    const s = this.deliveryList(sessionId, now);
    if (!s || (at === 'idle' && (s.v.status !== 'idle' || !s.v.tmux))) return {};
    const held = this.held(s.data, s.v.id);
    if (!held.length) return {};
    const fresh = held.filter((h) => h.want.handedAt === undefined);
    const asks = held.filter((h) => h.want.kind !== 'done' && h.want.handedAt !== undefined);
    const shownAgo = (h: Held) => now - (h.want.remindedAt ?? h.want.handedAt ?? -Infinity);
    const out: Reply = {};
    let shown: Held[];
    if (at === 'tool') {
      const stale = asks.filter((h) => shownAgo(h) >= REMIND_MS);
      if (!fresh.length && !stale.length) return {};
      out.context = [fresh.length ? handText(fresh) : '', stale.length ? remindText(stale) : ''].filter(Boolean).join('\n\n');
      shown = [...fresh, ...stale];
    } else if (at === 'prompt') {
      const summed = asks.filter((h) => shownAgo(h) >= SUMMARY_QUIET_MS);
      if (!fresh.length && !summed.length) return {};
      out.context = [fresh.length ? handText(fresh) : '', summed.length ? summaryLine(summed) : ''].filter(Boolean).join('\n\n');
      shown = [...fresh, ...summed];
    } else {
      const retry = asks.filter((h) => h.want.idleRetryAt === undefined && shownAgo(h) >= IDLE_RETRY_MS);
      shown = [...fresh, ...retry];
      if (!shown.length) return {};
      out.prompt = idlePrompt(shown, !fresh.length);
      for (const h of retry) h.want.idleRetryAt = now;
    }
    this.hand(shown, now);
    this.write(s.data, now);
    return out;
  }

  /**
   * At the end of a turn: block it while one of the owner's requests (Explain more, Ask, Check the list, Handle it for me,
   * Refuse) waits for an answer, and say any
   * done note not said yet in the same block. A done note alone never sends a turn back (it is only information, and
   * would use up one of the mod's send-backs of the turn): the next step, prompt or idle wake-up says it.
   */
  stop(sessionId: string, now = this.clock()): { block?: string } {
    const s = this.deliveryList(sessionId, now);
    if (!s) return {};
    const held = this.held(s.data, s.v.id);
    const open = held.filter((h) => h.want.kind !== 'done');
    if (!open.length) return {};
    const done = held.filter((h) => h.want.kind === 'done');
    const block = stopText(open, done);
    this.hand([...open, ...done], now);
    this.write(s.data, now);
    return { block };
  }
}

const instances = new WeakMap<object, WaitingOnYou>();
export function waitingOnYou(ctx: Ctx): WaitingOnYou {
  let w = instances.get(ctx);
  if (!w) { w = new WaitingOnYou(ctx); instances.set(ctx, w); }
  return w;
}
