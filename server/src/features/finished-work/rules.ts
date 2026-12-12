import { commandKinds } from '../../lib/errorParse.js';
import { EDIT_TOOLS, commitsFrom, errorsFrom, filesFrom, MAX_COMMITS, MAX_FILES, type CatchCommit, type CatchFile, type CatchRow } from '../../lib/catchUp.js';

/**
 * Finished-work queue: the pure rules. A job is a run of turns of one session that changed something; one
 * card per job, and later turns of the same session join the card until it is dealt with. Nothing here reads a file, the
 * database or the clock (the service does); every function takes what it needs, so the rules are tested alone.
 *
 * Wording: a card says what CodeWorks saw. "Not verified" is never a verdict on the work; it lists what CodeWorks could not
 * see checked.
 */

/** What one turn (the events between two stops) showed. */
export interface TurnFacts {
  files: CatchFile[];
  fileCount: number;
  commits: CatchCommit[];
  /** The time of the last edit tool call, or null if the turn made none. */
  lastEditAt: number | null;
  /** The time of the last test or build command that ran (finished or failed), or null. */
  lastCheckAt: number | null;
  /** The test or build runs that failed and were not run again to a pass in the turn: the error text, masked. */
  failedChecks: string[];
}

/** The frozen summary on a card (events go after 30 days; this stays). */
export interface JobFacts {
  /** What was asked: the first prompt of the job, masked and cut. */
  asked: string;
  /** What Claude said at the end of the last turn, masked and cut. */
  reply: string;
  files: CatchFile[];
  fileCount: number;
  commits: CatchCommit[];
  turns: number;
  lastEditAt: number | null;
  lastCheckAt: number | null;
  failedChecks: string[];
}

export const MAX_FAILED = 5;

/** A turn makes a card only if it changed a file or made a commit: an answered question is not work. */
export const makesCard = (t: TurnFacts): boolean => t.fileCount > 0 || t.commits.length > 0;

/** The facts of one turn from the events between two stops. */
export function turnFacts(rows: CatchRow[], cwd: string, skip: ReadonlySet<string> = new Set()): TurnFacts {
  const { files, count } = filesFrom(rows, cwd, skip);
  const commits = commitsFrom(rows);
  let lastEditAt: number | null = null;
  let lastCheckAt: number | null = null;
  for (const r of rows) {
    if (r.kind === 'post_tool_use' && EDIT_TOOLS.has(r.tool) && r.file && !skip.has(r.file)) lastEditAt = Math.max(lastEditAt ?? 0, r.ts);
    if ((r.kind === 'post_tool_use' || r.kind === 'tool_failure') && r.tool === 'Bash' && commandKinds(r.command).size > 0 && !(r.kind === 'tool_failure' && r.interrupt)) lastCheckAt = Math.max(lastCheckAt ?? 0, r.ts);
  }
  const failedChecks = errorsFrom(rows, cwd).filter((e) => e.kind !== 'claude' && !e.passedLater && !e.otherPassedLater).map((e) => e.message).slice(0, MAX_FAILED);
  return { files, fileCount: count, commits, lastEditAt, lastCheckAt, failedChecks };
}

/** Add a turn to a job (null: this turn starts it). Files and commits join by name and hash, capped. */
export function joinTurn(job: JobFacts | null, t: TurnFacts, said: { asked: string; reply: string }): JobFacts {
  if (!job) return { asked: said.asked, reply: said.reply, files: t.files, fileCount: t.fileCount, commits: t.commits, turns: 1, lastEditAt: t.lastEditAt, lastCheckAt: t.lastCheckAt, failedChecks: t.failedChecks };
  const by = new Map(job.files.map((f) => [f.path, { ...f }]));
  let extra = 0;
  for (const f of t.files) {
    const had = by.get(f.path);
    if (had) { had.edits += f.edits; had.at = Math.max(had.at, f.at); } else if (by.size < MAX_FILES) by.set(f.path, { ...f }); else extra++;
  }
  const hashes = new Set(job.commits.map((c) => c.hash));
  const commits = [...job.commits, ...t.commits.filter((c) => !hashes.has(c.hash))].slice(-MAX_COMMITS);
  return {
    asked: job.asked || said.asked,
    reply: said.reply || job.reply,
    files: [...by.values()],
    // The count of different files: the ones already named, plus the new ones that did not fit in the list.
    fileCount: Math.max(job.fileCount, by.size) + extra + (t.fileCount - t.files.length),
    commits,
    turns: job.turns + 1,
    lastEditAt: t.lastEditAt === null ? job.lastEditAt : Math.max(job.lastEditAt ?? 0, t.lastEditAt),
    lastCheckAt: t.lastCheckAt === null ? job.lastCheckAt : Math.max(job.lastCheckAt ?? 0, t.lastCheckAt),
    // A turn that ran a test or build tells how the checks stand now; a turn that ran none leaves the last word as it was.
    failedChecks: t.lastCheckAt === null ? job.failedChecks : t.failedChecks,
  };
}

/** What CodeWorks saw about the world around the job at the time asked (it changes, so it is not frozen on the card). */
export interface Around {
  /** Open rows in the Error inbox for the job's project. */
  openErrors: number;
  /** Steps of the session's checklist still open (0 when it has none). */
  openSteps: number;
  /** Changed files not committed yet (null: not known, e.g. no git). */
  uncommitted: number | null;
}

const s = (n: number, one: string, many: string) => (n === 1 ? one : many);

/**
 * "What CodeWorks could not see verified": plain checks, worded as what it saw, never as a judgement. A job with an edit and no
 * test or build run after it says so; a test or build that ran and failed is reported as that run's result, not as the work's.
 */
export function notVerified(job: Pick<JobFacts, 'lastEditAt' | 'lastCheckAt' | 'failedChecks' | 'fileCount'>, a: Around): string[] {
  const out: string[] = [];
  if (job.lastEditAt !== null) {
    if (job.lastCheckAt === null) out.push('No test or build ran in this job.');
    else if (job.lastCheckAt < job.lastEditAt) out.push('No test or build ran after the last edit.');
  }
  for (const m of job.failedChecks) out.push(`The last test or build run reported: ${m}`);
  if (a.openErrors > 0) out.push(`${a.openErrors} open ${s(a.openErrors, 'row', 'rows')} in the Error inbox for this project.`);
  if (a.openSteps > 0) out.push(`${a.openSteps} checklist ${s(a.openSteps, 'step is', 'steps are')} still open.`);
  if (a.uncommitted) out.push(`${a.uncommitted} changed ${s(a.uncommitted, 'file is', 'files are')} not committed yet.`);
  return out;
}

/* ------------------------------------------------------------------ states */

/** open: nobody has looked. sent_back: the person sent a note to Claude and it hasn't finished again. parked: hidden until a date. reviewed: dealt with. */
export type CardStatus = 'open' | 'sent_back' | 'parked' | 'reviewed';
export interface CardState { status: CardStatus; parkedUntil: number | null; firstAt: number }

/** The state a card shows now: a park that has run out is open again. */
export function effective(c: CardState, now: number): CardStatus {
  if (c.status === 'parked') return c.parkedUntil === null || c.parkedUntil <= now ? 'open' : 'parked';
  // A note sent back waits SENT_BACK_RECOUNT_MS for the session to finish again; after that the card counts again
  // (the session may have ended, or never answered), so work is never hidden for good.
  if (c.status === 'sent_back' && c.parkedUntil !== null && c.parkedUntil <= now) return 'open';
  return c.status;
}

/** How long a sent-back card stays out of the count before it counts again. */
export const SENT_BACK_RECOUNT_MS = 24 * 3600_000;

/** The most cards one project may have that are not dealt with; a turn past it is not given a card of its own. */
export const MAX_OPEN_PER_PROJECT = 50;

/** The cards that count as review debt now: finished work nobody has looked at, not parked, oldest first. */
export function debtOf<T extends CardState>(cards: T[], now: number): T[] {
  return cards.filter((c) => effective(c, now) === 'open').sort((a, b) => a.firstAt - b.firstAt);
}

/** The longest a card can be parked: a year (a park is "not now", not "never"). */
export const MAX_PARK_MS = 366 * 86_400_000;

/** A park date from the body: a time in the future, at most a year ahead. Null when it is not one. */
export function parkDate(x: unknown, now: number): number | null {
  return typeof x === 'number' && Number.isFinite(x) && x > now && x <= now + MAX_PARK_MS ? Math.round(x) : null;
}

/** A session's checklist steps still open. */
export const openStepsText = (n: number) => (n > 0 ? `still has ${n} ${s(n, 'step', 'steps')}` : '');

/** One line of what a job is, for the Home card and the ribbon's tip. */
export function jobLine(j: Pick<JobFacts, 'fileCount' | 'commits' | 'turns'>): string {
  const bits = [`${j.fileCount} ${s(j.fileCount, 'file', 'files')} changed`];
  if (j.commits.length) bits.push(`${j.commits.length} ${s(j.commits.length, 'commit', 'commits')}`);
  if (j.turns > 1) bits.push(`${j.turns} turns`);
  return bits.join(', ');
}
