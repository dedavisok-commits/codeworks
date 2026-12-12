import os from 'node:os';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import type { CwEvent } from '../../lib/events.js';
import { projectGate } from '../../lib/featureProject.js';
import fs from 'node:fs';
import { lockedWhy, skippedWhy } from '../../lib/folderSafety.js';
import { listAt, withDirInside } from '../../lib/safeFs.js';
import { launchFolder } from '../../services/bridgeCaller.js';
import { SECOND } from '../../services/accounts.js';
import { compatOf } from '../../services/compat/pin.js';
import { warmClaudeVersion } from '../../services/claudeVersion.js';
import { transcriptFor } from '../../services/transcripts.js';
import { handsOffOf, slugOf } from '../../services/tempSpace.js';
import { MAX_RUNS, metaOf, readGoal, runsOf, type Goal, type RunNow, type SavedWorkflow } from './reader.js';

/** How many of a session's latest turn ends are looked at to tell how long a workflow has been listed. */
export const LOOK_BACK = 60;
export const MAX_SAVED = 60;
const META_BYTES = 8 * 1024;
/** At most this many .js files are opened in one folder, whatever they hold. */
export const MAX_TRIES = 200;

/** The first META_BYTES of a plain file (no link, not a FIFO or device, one name), or null. Only that much is ever read. */
function headOf(at: string): string | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(at, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) return null;
    const buf = Buffer.alloc(Math.min(st.size, META_BYTES));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString('utf8');
  } catch { return null; } finally { if (fd !== null) try { fs.closeSync(fd); } catch { /* closed */ } }
}

export interface RunShown extends RunNow {
  /** When the oldest turn end in a row that lists it was, or null when only the latest does. */
  since: number | null;
}

export interface WorkflowsAnswer {
  session: string;
  /** Can this be read at all: a session on another box has no list of background work here. */
  readable: boolean;
  why?: string;
  /** When the turn end that the runs are read from happened; null when there has been none (or no list). */
  asOf: number | null;
  runs: RunShown[];
  /** The goal set last, read from the session's log; null when there is none or it can't be seen. */
  goal: Goal | null;
  goalNote: string | null;
  /** The installed Claude Code against the tested one: the log's wording is not promised by Anthropic, so a newer one is flagged. */
  compat: 'tested' | 'newer' | 'older' | 'unknown';
  saved: { project: SavedWorkflow[]; personal: SavedWorkflow[]; note: string | null };
}

const isMainStop = (e: CwEvent) => e.agent === 'main' && (e.kind === 'stop' || e.kind === 'stop_failure');

/** The running workflows at the latest turn end, and for each how far back the unbroken row of turn ends that list it goes. */
export function runsFrom(stops: CwEvent[]): { asOf: number | null; runs: RunShown[] } {
  const listed = stops.filter(isMainStop).filter((e) => runsOf(e.payload) !== null);
  const last = listed[listed.length - 1];
  if (!last) return { asOf: null, runs: [] };
  const now = runsOf(last.payload) ?? [];
  const runs = now.slice(0, MAX_RUNS).map((r): RunShown => {
    let since: number | null = null;
    for (let i = listed.length - 2; i >= 0; i--) {
      if (!(runsOf(listed[i].payload) ?? []).some((x) => x.id === r.id)) break;
      since = listed[i].ts;
    }
    return { ...r, since };
  });
  return { asOf: last.ts, runs };
}

/** The saved workflows in a folder: the `meta` text of each .js file, never run. */
function savedIn(root: string, rel: string): SavedWorkflow[] {
  try {
    return withDirInside(root, rel, (dir) => {
      const out: SavedWorkflow[] = [];
      let tried = 0;
      for (const name of listAt(dir).sort()) {
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}\.js$/.test(name)) continue;
        if (tried++ >= MAX_TRIES) break;
        const text = headOf(`${dir.path}/${name}`);
        const m = text === null ? null : metaOf(name, text);
        if (m) out.push(m);
        if (out.length >= MAX_SAVED) break;
      }
      return out;
    }) ?? [];
  } catch { return []; }
}

/** The account's own config folder: Main's ~/.claude, claude2's folder. */
const accountDir = (account: '1' | '2' | undefined) => personalDirForTests ?? (account === '2' ? SECOND.dir : path.join(os.homedir(), '.claude'));
let personalDirForTests: string | null = null;
/** Tests only: read the account's saved workflows from this folder instead of the real account folder. */
export function setPersonalDirForTests(dir: string | null): void { personalDirForTests = dir; }

/*
 * There is no refusal here for any project's folder, on purpose: CodeWorks never refuses a project's own session.
 */

/** Why a session's files are not read at all: an automatic desk, or one of CodeWorks' own test sessions. Null when they may be. */
export function handsOff(ctx: Ctx, sessionId: string): 'desk' | 'test' | null {
  return handsOffOf(ctx.sessions.get(sessionId), sessionId, slugOf(ctx.sessions.get(sessionId)?.cwd || ''), ctx.sessions);
}

export async function answerFor(ctx: Ctx, sessionId: string): Promise<WorkflowsAnswer> {
  const view = ctx.sessions.get(sessionId);
  const base: WorkflowsAnswer = {
    session: sessionId, readable: true, asOf: null, runs: [], goal: null, goalNote: null, compat: 'unknown',
    saved: { project: [], personal: [], note: null },
  };
  if (!view) return { ...base, readable: false, why: 'CodeWorks does not know that session.' };
  if (view.host) return { ...base, readable: false, why: 'This session runs on another box. CodeWorks does not get its list of background work, so only the count of Workflow calls (in the session tools) is known.' };

  // Both ways a turn can end (a failed turn lists its background work too).
  const stops = [...ctx.events.query({ session: sessionId, kind: 'stop', limit: LOOK_BACK }), ...ctx.events.query({ session: sessionId, kind: 'stop_failure', limit: LOOK_BACK })]
    .sort((x, y) => x.id - y.id).slice(-LOOK_BACK);
  const { asOf, runs } = runsFrom(stops);

  let compat: WorkflowsAnswer['compat'] = 'unknown';
  try { compat = compatOf(await warmClaudeVersion()).state; } catch { /* unknown */ }

  // The folder Claude was started in (view.cwd follows its cd), on its real path, through the folder locks, before any read.
  const folder = launchFolder(view) ?? view.cwd;
  const locked = ((): string | null => {
    try { const real = fs.realpathSync(folder); return lockedWhy(real) ?? skippedWhy(real); } catch { return "The session's folder could not be checked."; }
  })();

  let goal: Goal | null = null;
  let goalNote: string | null = null;
  if (locked) goalNote = `CodeWorks doesn't read this session's log or folder: ${locked}`;
  else {
    const file = transcriptFor(ctx, sessionId);
    if (!file) goalNote = "The session's log was not found, so a goal can't be read.";
    else {
      const g = readGoal(file);
      if (!g) goalNote = "The session's log could not be read, so a goal can't be read.";
      else { goal = g.goal; if (!g.goal && g.more) goalNote = "Only the end of a long log is read; a goal set long ago would not show."; }
    }
  }

  const saved: WorkflowsAnswer['saved'] = { project: [], personal: savedIn(accountDir(view.account), 'workflows'), note: null };
  if (locked) saved.note = 'This session\'s folder is locked, so its saved workflows are not listed.';
  else {
    try { saved.project = savedIn(projectGate(ctx, folder), '.claude/workflows'); } catch (e) { saved.note = (e as Error).message; }
  }

  return { ...base, asOf, runs, goal, goalNote, compat, saved };
}
