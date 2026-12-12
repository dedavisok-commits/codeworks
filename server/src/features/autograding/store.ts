import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from '../../config.js';
import type { FeatureStore } from '../types.js';
import { GRADING_ASSUMPTIONS as A, GRADING_LIMITS as L } from './assumptions.js';

/**
 * What Autograding keeps per project, in CodeWorks' own state folder (STATE_DIR/autograding/<hash of the project>.json, mode 600),
 * outside the project: the approved copy of grading.json (the only tests that ever run: an edit of the project's file does not
 * change them), the runs, the timer, and the name the student typed. The score a route reports, and the CSV, come from THIS record.
 * The files in the project (.codeworks/grade/) are copies for the student to read; nothing reads a score back from them. This is a
 * practice record, not protection: anything running as the same user (a Claude session included) can change these files too.
 */

export type TestState = 'passed' | 'failed' | 'not-run';
export interface TestResult {
  title: string;
  points: number;
  earned: number;
  state: TestState;
  /** Plain words: why it failed or did not run. */
  reason: string;
  /** The end of the output, masked and cut (empty when it passed). */
  detail: string;
  durationMs: number;
}
export interface GradeRun {
  id: string;
  at: number;
  endedAt: number | null;
  source: 'manual' | 'timer';
  /** 'complete': every test ran to an end (a failed test is still complete). 'incomplete': something did not run; no score is reported. */
  state: 'running' | 'complete' | 'incomplete';
  score: number;
  outOf: number;
  tests: TestResult[];
  /** The git commit the work was at (null: not a git project or no commit). */
  commit: string | null;
  /** Changes not saved in git were there, so the commit does not describe the files that ran. */
  dirty: boolean;
  /** sha256 of the approved grading.json text. */
  gradingHash: string;
  /** sha256 of the digest of the files the commands run (deps) at the time. */
  testsHash: string;
  sandboxed: boolean;
  /** The run was made on a copy of the project; its hash (over every copied file's path and sha256) and how many files. */
  snapshotHash: string;
  snapshotFiles: number;
  warnings: string[];
  /** sha256 over the fields above that make the score (see grader.ts resultHash). */
  resultHash: string;
}
export interface Approved { text: string; hash: string; at: number; deps: Record<string, string> }
export interface ProjectGrade {
  project: string;
  approved: Approved | null;
  /** Newest first, at most keepRuns. */
  runs: GradeRun[];
  timer: { on: boolean; minutes: number };
  /** What the student typed for the name in the CSV (empty: none). */
  name: string;
  /** What the project's files looked like when the last run began (the timer runs only when this changes). */
  fingerprint: string | null;
  lastRunAt: number | null;
  /** The timer could not run because files the tests depend on changed: shown in the status, not kept as a run. */
  timerBlocked: { at: number; changes: string[] } | null;
}

export const dir = (): string => path.join(STATE_DIR, 'autograding');
const fileOf = (project: string): string => path.join(dir(), `${crypto.createHash('sha256').update(project).digest('hex').slice(0, 16)}.json`);
const blank = (project: string): ProjectGrade => ({ project, approved: null, runs: [], timer: { on: A.timerDefaultOn, minutes: A.timerDefaultMinutes }, name: '', fingerprint: null, lastRunAt: null, timerBlocked: null });

/** The project's saved record; a blank one when there is none or the file can't be read. Never throws. */
export function loadGrade(project: string): ProjectGrade {
  try {
    const j = JSON.parse(fs.readFileSync(fileOf(project), 'utf8')) as Partial<ProjectGrade>;
    if (j.project !== project) return blank(project);
    const s = blank(project);
    if (j.approved && typeof j.approved.text === 'string' && /^[0-9a-f]{64}$/.test(String(j.approved.hash))) {
      s.approved = { text: j.approved.text, hash: j.approved.hash, at: Number(j.approved.at) || 0, deps: j.approved.deps && typeof j.approved.deps === 'object' ? j.approved.deps : {} };
    }
    if (Array.isArray(j.runs)) s.runs = (j.runs as GradeRun[]).filter((r) => r && typeof r.id === 'string').slice(0, L.keepRuns);
    if (j.timer && typeof j.timer.on === 'boolean' && Number.isInteger(j.timer.minutes)) s.timer = { on: j.timer.on, minutes: Math.min(A.timerMaxMinutes, Math.max(A.timerMinMinutes, j.timer.minutes)) };
    if (typeof j.name === 'string') s.name = j.name.slice(0, L.nameChars);
    if (typeof j.fingerprint === 'string') s.fingerprint = j.fingerprint;
    if (typeof j.lastRunAt === 'number') s.lastRunAt = j.lastRunAt;
    if (j.timerBlocked && typeof j.timerBlocked.at === 'number' && Array.isArray(j.timerBlocked.changes)) s.timerBlocked = { at: j.timerBlocked.at, changes: j.timerBlocked.changes.map(String).slice(0, 10) };
    return s;
  } catch { return blank(project); }
}

/** Saves the record: a temporary file in the same folder, then a rename over the old one. */
export function saveGrade(s: ProjectGrade): void {
  fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
  const file = fileOf(s.project);
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Changes a project's record and saves it. Synchronous, so two changes never interleave. */
export function updateGrade(project: string, fn: (s: ProjectGrade) => void): ProjectGrade {
  const s = loadGrade(project);
  fn(s);
  s.runs = s.runs.slice(0, L.keepRuns);
  saveGrade(s);
  return s;
}

/** Puts a run first in the project's list, or replaces the one with its id. */
export function putRun(s: ProjectGrade, r: GradeRun): void {
  const i = s.runs.findIndex((x) => x.id === r.id);
  if (i >= 0) s.runs[i] = r; else s.runs.unshift(r);
}

/** Every project that has a saved record. */
export function allGrades(): ProjectGrade[] {
  try {
    return fs.readdirSync(dir()).filter((f) => f.endsWith('.json')).flatMap((f) => {
      try { const j = JSON.parse(fs.readFileSync(path.join(dir(), f), 'utf8')) as ProjectGrade; return typeof j.project === 'string' ? [loadGrade(j.project)] : []; } catch { return []; }
    });
  } catch { return []; }
}

export function eraseGrade(project: string): void { try { fs.rmSync(fileOf(project), { force: true }); } catch { /* nothing there */ } }

/** The feature's declared stores. */
export const stores: FeatureStore[] = [{
  name: 'Autograding: the approved grading.json, the last few runs and the timer, per project',
  where: 'files',
  perProject: true,
  // A run still going (a timer run or Run now: neither needs a session, so Delete project does not wait for it) would write its
  // record back after the erase. Erase first (no approval left, so neither the timer nor Run now can start another run), then stop
  // the run going and wait for it, then erase what it wrote meanwhile. (Loaded when called: grader.ts imports this file.)
  eraseProject: async (ctx, project) => {
    const { graderFor } = await import('./grader.js');
    const g = graderFor(ctx);
    eraseGrade(project);
    const run = g.runs.current(project);
    if (!run) return;
    g.cancel(project);
    await run.done.catch(() => undefined);
    eraseGrade(project);
  },
  exportProject: (_ctx, project) => {
    const s = loadGrade(project);
    return s.approved || s.runs.length ? [{ path: 'autograding.json', data: JSON.stringify(s, null, 2) }] : [];
  },
}];
