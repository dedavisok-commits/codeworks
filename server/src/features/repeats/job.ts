import crypto from 'node:crypto';
import type { Ctx } from '../../ctx.js';
import { FolderProbe, lockedSentence, pathProblem } from '../../lib/folderSafety.js';
import { HttpError } from '../../lib/fsafe.js';
import { limitsOf } from '../../services/accountLimits.js';
import { nextRun, nextRuns, parseSchedule, type GoodSchedule } from '../../lib/schedule.js';
import { scanRootsOf } from '../../services/projects.js';
import { MODELS, projectFolderOf } from '../../services/sessions.js';
import { slugOf, handsOffOf } from '../../services/tempSpace.js';

/**
 * A repeating job: a message for Claude that CodeWorks sends again and again, each time into a session of its own that
 * it opens in the project (a helper, closed once it has reported back). The shape is general on purpose: a weekly security pass
 * or a dependency check is the same record with other words. A job is the owner's standing word for ONE text, so everything
 * that makes or changes one is checked here and by the routes (person-only), and a job read back from storage is checked again
 * before every run (a damaged or edited record fails closed).
 */

/** Jobs one project may hold, and all projects together. */
export const MAX_PER_PROJECT = 5;
export const MAX_JOBS = 20;
/** The shortest gap between two runs of one job: no faster than hourly. */
export const MIN_INTERVAL_MS = 60 * 60_000;
export const MAX_TEXT = 8_000;
export const MAX_NAME = 60;
/** Runs kept per job for the list. */
export const KEEP_RUNS = 20;
/** The default level of the account's 5-hour window at or above which a run is skipped. */
export const DEFAULT_ACCOUNT_PERCENT = 50;
/** The same for the weekly window (the one an account that reports no 5-hour window still reports). */
export const DEFAULT_WEEK_PERCENT = 90;
/** A job's token limit (all tokens counted from the run's transcript, cache reads included: an estimate). */
export const MIN_CAP = 100_000;
export const MAX_CAP = 50_000_000;
export const DEFAULT_CAP = 10_000_000;
/** What a run may be set to: never Bypass, never auto (a blocked tool stops and waits instead of acting). */
export const RUN_MODES = ['manual', 'acceptEdits', 'plan'] as const;
export type RunMode = (typeof RUN_MODES)[number];

/** Control characters other than line breaks and tabs, as Up next's jobs refuse them. */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

export type RunStatus = 'running' | 'done' | 'skipped' | 'stopped' | 'missed' | 'failed';
export interface RepeatRun {
  /** The time it was due. */
  at: number;
  status: RunStatus;
  /** Plain words: why it was skipped, missed, stopped or failed. */
  why?: string;
  sessionId?: string;
  tmux?: string;
  /** Tokens the run used, an estimate from its transcript. */
  tokens?: number;
  /** When its session first reported back; the run is still followed (and still limited) until the session closes. */
  reportedAt?: number;
  endedAt?: number;
}

export interface RepeatJob {
  id: string;
  /** The project folder, real path. */
  project: string;
  name: string;
  /** What was typed, and the same as a cron line. */
  schedule: string;
  cron: string;
  /** The text the owner wrote (the session is sent `promptFor(job)`: this with one line before it). */
  text: string;
  model: string;
  mode: RunMode;
  account: '1' | '2';
  tokenCap: number;
  maxAccountPercent: number;
  maxWeekPercent: number;
  paused: boolean;
  /** Paused by CodeWorks, not the owner: plain words. */
  pausedWhy?: string;
  addedAt: number;
  /** Which feature made the job (a short fixed word), when one did; the owner's own jobs have none. A feature finds its job by this, not by its text. */
  tag?: string;
  /** The next time it falls due, or null (never again). */
  nextAt: number | null;
  runs: RepeatRun[];
}

/** The one line CodeWorks puts before the owner's text, so the session knows nobody is watching. */
export function promptFor(j: Pick<RepeatJob, 'name' | 'text'>): string {
  return `This is a scheduled run of the repeating job "${j.name}", which the owner set up in CodeWorks. Do what is asked below, say the result in a few lines, and stop. Nobody is watching: if you need permission or an answer, say what you need and stop.\n\n${j.text}`;
}

/** What the owner is shown before adding, and must send back unchanged: a fingerprint of exactly what will be sent and when. */
export function approvalOf(j: Pick<RepeatJob, 'project' | 'name' | 'cron' | 'text' | 'model' | 'mode' | 'account' | 'tokenCap' | 'maxAccountPercent' | 'maxWeekPercent'>): string {
  return crypto.createHash('sha256').update(JSON.stringify([j.project, j.name, j.cron, j.model, j.mode, j.account, j.tokenCap, j.maxAccountPercent, j.maxWeekPercent, promptFor(j)])).digest('hex');
}

const fail = (code: number, msg: string) => new HttpError(code, msg);

/**
 * The project folder a job may be for: a real project folder (not locked, not skipped), and not a place machines run in (a desk
 * or a test copy: nothing of CodeWorks ever sends to those). Throws HttpError with plain words.
 */
export function projectOf(ctx: Ctx, folder: unknown): string {
  const bad = pathProblem(folder);
  if (bad) throw fail(400, bad);
  let real: string;
  try { real = ctx.sessions.resolveProjectDir(folder as string); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw fail(404, 'That folder no longer exists.');
    throw fail(400, (e as Error).message);
  }
  const probe = new FolderProbe();
  const locked = probe.lockedWhy(real);
  if (locked) throw fail(403, lockedSentence(locked));
  const skipped = probe.skippedWhy(real);
  if (skipped) throw fail(403, `CodeWorks never opens ${skipped}.`);
  if (projectFolderOf(real, scanRootsOf(ctx.settings.get()))?.path !== real) throw fail(400, 'A repeating job belongs to a project folder; this folder is not one.');
  if (handsOffOf(undefined, '', slugOf(real), ctx.sessions)) throw fail(403, 'That folder belongs to a machine (an always-on desk or a test copy), so a repeating job can never send anything there.');
  return real;
}

export interface JobInput {
  project: unknown; name?: unknown; schedule?: unknown; text?: unknown; model?: unknown; mode?: unknown; account?: unknown; tokenCap?: unknown; maxAccountPercent?: unknown; maxWeekPercent?: unknown;
}
export type JobFields = Pick<RepeatJob, 'project' | 'name' | 'schedule' | 'cron' | 'text' | 'model' | 'mode' | 'account' | 'tokenCap' | 'maxAccountPercent' | 'maxWeekPercent'>;

/** The schedule parsed and held to the minimum gap: the next 12 runs must each be at least an hour after the one before. */
export function scheduleOf(text: unknown, now: number): GoodSchedule {
  const s = parseSchedule(typeof text === 'string' ? text : '');
  if (!s.ok) throw fail(400, s.error);
  const runs = nextRuns(s, new Date(now), 12);
  if (!runs.length) throw fail(400, 'That schedule never comes due.');
  for (let i = 1; i < runs.length; i++) {
    if (runs[i].getTime() - runs[i - 1].getTime() < MIN_INTERVAL_MS) throw fail(400, 'A repeating job runs at most once an hour. Pick an hourly, daily, weekday or weekly time.');
  }
  return s;
}

const int = (x: unknown): number | null => (typeof x === 'number' && Number.isInteger(x) ? x : null);

/** Everything a job is made of, checked. Throws HttpError (400 for a value, 403 for a place) in plain words. */
export function checkInput(ctx: Ctx, input: JobInput, now: number): JobFields {
  const project = projectOf(ctx, input.project);
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > MAX_NAME || CONTROL.test(name) || /[\r\n]/.test(name) || name.includes('"')) throw fail(400, `Give the job a name of 1 to ${MAX_NAME} characters, on one line, without quotation marks.`);
  const text = typeof input.text === 'string' ? input.text.replace(/\r\n/g, '\n').trim() : '';
  if (!text) throw fail(400, 'Write the message the job sends.');
  if (text.length > MAX_TEXT) throw fail(400, `A job's message is at most ${MAX_TEXT} characters.`);
  if (CONTROL.test(text)) throw fail(400, 'The message has a control character in it; use plain text.');
  const sched = scheduleOf(input.schedule, now);
  const model = typeof input.model === 'string' ? input.model : 'sonnet';
  if (!(MODELS as readonly string[]).includes(model)) throw fail(400, `The model is one of ${MODELS.join(', ')}.`);
  const mode = typeof input.mode === 'string' ? input.mode : 'manual';
  if (!(RUN_MODES as readonly string[]).includes(mode)) throw fail(400, `A repeating job runs in ${RUN_MODES.join(', ')} mode; it never runs in Bypass.`);
  const account = input.account === '2' ? '2' : '1';
  const tokenCap = input.tokenCap === undefined ? DEFAULT_CAP : int(input.tokenCap);
  if (tokenCap === null || tokenCap < MIN_CAP || tokenCap > MAX_CAP) throw fail(400, `The token limit is a whole number from ${MIN_CAP} to ${MAX_CAP}.`);
  const maxAccountPercent = input.maxAccountPercent === undefined ? DEFAULT_ACCOUNT_PERCENT : int(input.maxAccountPercent);
  if (maxAccountPercent === null || maxAccountPercent < 1 || maxAccountPercent > 100) throw fail(400, 'The account level is a whole number from 1 to 100.');
  const maxWeekPercent = input.maxWeekPercent === undefined ? DEFAULT_WEEK_PERCENT : int(input.maxWeekPercent);
  if (maxWeekPercent === null || maxWeekPercent < 1 || maxWeekPercent > 100) throw fail(400, 'The weekly level is a whole number from 1 to 100.');
  return { project, name, schedule: sched.text, cron: sched.cron, text, model, mode: mode as RunMode, account, tokenCap, maxAccountPercent, maxWeekPercent };
}

/** The next time `cron` falls due after `after`, as a time, or null. */
export function nextDue(cron: string, after: number): number | null {
  const s = parseSchedule(cron);
  return nextRun(s, new Date(after))?.getTime() ?? null;
}

/** What the owner should know before approving: the guards that will not act. Plain sentences. */
export function warningsFor(ctx: Ctx, account: '1' | '2', fuelOn: boolean, mode?: RunMode): string[] {
  const out: string[] = [];
  const l = limitsOf(ctx, account);
  if (!l?.fiveHour) out.push('This account reports no 5-hour usage reading, so the 5-hour level is not checked.');
  if (!l?.week) out.push('This account reports no weekly usage reading, so the weekly level is not checked.');
  if (!fuelOn) out.push('The Hard fuel stop is off, so it will not pause a run.');
  if (mode === 'acceptEdits') out.push('Runs are in accept-edits mode: nobody is there to look at them, and Claude may edit files without asking.');
  out.push('Runs use the Main account.');
  return out;
}
