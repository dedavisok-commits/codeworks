import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from '../../config.js';
import type { FeatureStore } from '../types.js';
import { NO_SPEC, type DoneSpec } from './doneFile.js';

/**
 * What the Done gate keeps per project, in CodeWorks' own state folder (STATE_DIR/done-gate/<hash of the project>.json,
 * mode 600), never in the project: the approved copy of done.md (the only commands that ever run: a session that can write
 * the project's file can't soften the gate), whether the gate is on for the project, the last results and any hand-back.
 */

export type CheckId = 'test' | 'lint' | 'style' | 'requirements';
export type CheckState = 'passed' | 'failed' | 'skipped' | 'incomplete';

export interface CheckResult {
  id: CheckId;
  /** The words shown for it. */
  label: string;
  /** Who says so: CodeWorks ran or read it ('codeworks'), or it is Claude's own mark ('claude': the Requirements' status). */
  by: 'codeworks' | 'claude';
  state: CheckState;
  /** The command that ran (the approved one). */
  command?: string;
  exitCode?: number | null;
  timedOut?: boolean;
  durationMs?: number;
  /** The command ran under bubblewrap (no network, project read-only unless done.md says writable). */
  sandboxed?: boolean;
  /** What to show: the end of the command's output, or the list of findings, or why it was skipped. Capped. */
  detail: string;
  /** Requirements only, when some are not marked met: how many, of how many (the detail is cut from the front when long). */
  unmet?: { open: number; of: number };
}

export type ReportState = 'running' | 'passed' | 'failed' | 'incomplete';
export interface Report {
  id: string;
  at: number;
  endedAt: number | null;
  source: 'gate' | 'manual';
  sessionId: string | null;
  state: ReportState;
  checks: CheckResult[];
  /** Files the commands depend on that changed since the approval: the run did not happen (plain-words sentences). */
  needsApproval?: string[];
  /** Plain-words warnings: the file differs from the approved copy, test files are gone, a line wasn't understood. */
  warnings: string[];
  /** The person stopped the run (Stop the checks, or Turn off): it decides no turn, so nothing is sent back. */
  stopped?: boolean;
  /** Gate only: the send-back this report led to ('block'), a hand-back, a plain pass, or nothing (a manual run). */
  outcome?: 'blocked' | 'handed-back' | 'passed' | 'not-finished' | 'accepted';
  attempt?: number;
  tries?: number;
}

export interface HandBack {
  /** 'failing' (default): the tries ran out and checks still fail. 'needs-approval': the gate did not run because a file its commands depend on changed. 'did-not-finish': the checks started but did not finish (timed out, the sandbox could not start). */
  kind?: 'failing' | 'needs-approval' | 'did-not-finish';
  at: number;
  sessionId: string | null;
  tries: number;
  /** One line per failing check: "test: npm test failed (exit 1)". */
  failing: string[];
  reportId: string;
}

/** What a person approved: the commands and options, the files they run (a digest, deps.ts), and the test files then. */
export interface Approved { spec: DoneSpec; at: number; testFiles: number | null; deps: Record<string, string> }
export interface ProjectState {
  project: string;
  /** The gate is on for this project (turned on by approving; turned off by the person). */
  enabled: boolean;
  approved: Approved | null;
  /** Newest first, at most KEEP_REPORTS. */
  reports: Report[];
  handBack: HandBack | null;
  /** The person pressed "Accept anyway": the next check passes once (until this time). */
  waiveUntil: number | null;
  /** Every "Accept anyway" and every approval, newest first, at most KEEP_LOG. */
  log: Array<{ at: number; what: 'approved' | 'accepted' | 'turned-off'; note: string }>;
}

export const KEEP_REPORTS = 10;
export const KEEP_LOG = 30;
export const DETAIL_MAX = 6000;

export const dir = (): string => path.join(STATE_DIR, 'done-gate');
const fileOf = (project: string): string => path.join(dir(), `${crypto.createHash('sha256').update(project).digest('hex').slice(0, 16)}.json`);

const blank = (project: string): ProjectState => ({ project, enabled: false, approved: null, reports: [], handBack: null, waiveUntil: null, log: [] });

const isSpec = (v: unknown): v is DoneSpec => {
  const s = v as DoneSpec | null;
  return !!s && typeof s === 'object' && (s.test === null || typeof s.test === 'string') && (s.lint === null || typeof s.lint === 'string')
    && typeof s.style === 'boolean' && typeof s.requirements === 'boolean' && Number.isInteger(s.tries) && Number.isInteger(s.minutes);
};

/**
 * Reads the saved state. No file: a blank one. `strict` (update) throws when the file is there but can't be read for a
 * moment (EMFILE, EIO, EACCES), so a blank is never saved over the real state; a file that doesn't parse, isn't an object
 * or names another project is moved aside to `<file>.bad-<time>` first (each damaged copy kept), then a blank one starts.
 */
function readState(project: string, strict: boolean): ProjectState {
  const file = fileOf(project);
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT' || !strict) return blank(project);
    throw e;
  }
  let j: Partial<ProjectState> | null = null;
  try { j = JSON.parse(text) as Partial<ProjectState>; } catch { /* damaged: below */ }
  if (!j || typeof j !== 'object' || Array.isArray(j) || j.project !== project) {
    if (strict) fs.renameSync(file, `${file}.bad-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`);
    return blank(project);
  }
  const s = blank(project);
  s.enabled = j.enabled === true;
  if (j.approved && isSpec(j.approved.spec)) s.approved = { spec: { ...NO_SPEC, ...j.approved.spec }, at: Number(j.approved.at) || 0, testFiles: typeof j.approved.testFiles === 'number' ? j.approved.testFiles : null, deps: j.approved.deps && typeof j.approved.deps === 'object' ? j.approved.deps : {} };
  if (Array.isArray(j.reports)) s.reports = j.reports.slice(0, KEEP_REPORTS) as Report[];
  if (j.handBack && typeof j.handBack === 'object') s.handBack = j.handBack as HandBack;
  if (typeof j.waiveUntil === 'number') s.waiveUntil = j.waiveUntil;
  if (Array.isArray(j.log)) s.log = j.log.slice(0, KEEP_LOG) as ProjectState['log'];
  return s;
}

/** The project's saved state; a blank one when there is none or the file can't be read. Never throws. */
export function loadState(project: string): ProjectState {
  try { return readState(project, false); } catch { return blank(project); }
}

/** Saves the state: a temporary file in the same folder, then a rename over the old one. A failed save leaves no temporary file. */
export function saveState(s: ProjectState): void {
  fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
  const file = fileOf(s.project);
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * Changes a project's state and saves it. Synchronous, so two changes never interleave. Throws, saving nothing, when the
 * saved file is there but can't be read, so a passing read error never erases the approval and the log.
 */
export function update(project: string, fn: (s: ProjectState) => void): ProjectState {
  const s = readState(project, true);
  fn(s);
  s.reports = s.reports.slice(0, KEEP_REPORTS);
  s.log = s.log.slice(0, KEEP_LOG);
  saveState(s);
  return s;
}

/** Puts a report first in the project's list, or replaces the one with its id. */
export function putReport(s: ProjectState, r: Report): void {
  const i = s.reports.findIndex((x) => x.id === r.id);
  if (i >= 0) s.reports[i] = r; else s.reports.unshift(r);
}

/** Every project that has saved state: [{ project }]. */
export function allStates(): ProjectState[] {
  try {
    return fs.readdirSync(dir()).filter((f) => f.endsWith('.json')).flatMap((f) => {
      try { const j = JSON.parse(fs.readFileSync(path.join(dir(), f), 'utf8')) as ProjectState; return typeof j.project === 'string' ? [loadState(j.project)] : []; } catch { return []; }
    });
  } catch { return []; }
}

/** Erases one project's state (Delete project), with any damaged copies moved aside from it (`<file>.bad-<time>`). */
export function eraseState(project: string): void {
  const file = fileOf(project);
  try { fs.rmSync(file, { force: true }); } catch { /* nothing there */ }
  const bad = `${path.basename(file)}.bad`;
  let names: string[] = [];
  try { names = fs.readdirSync(dir()); } catch { /* no folder */ }
  for (const n of names) if (n === bad || n.startsWith(`${bad}-`)) { try { fs.rmSync(path.join(dir(), n), { force: true }); } catch { /* gone */ } }
}

/** The feature's declared stores: the per-project state file, and its export. */
export const stores: FeatureStore[] = [{
  name: 'The Done gate: the approved done.md commands, the last results and any hand-back, per project',
  where: 'files',
  perProject: true,
  eraseProject: (_ctx, project) => eraseState(project),
  exportProject: (_ctx, project) => {
    const s = loadState(project);
    return s.approved || s.reports.length ? [{ path: 'done-gate.json', data: JSON.stringify(s, null, 2) }] : [];
  },
}];
