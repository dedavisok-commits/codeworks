import path from 'node:path';
import { maskSecrets } from '../services/control/box.js';
import { commandFailure, commandKind, commandKinds, buildFailed, testsPassed } from './errorParse.js';

/**
 * The catch-up card (the feature "Catch-up card: what happened while you were away"): what CodeWorks itself saw a
 * session do between two moments, built only from what it already stores. Claude is never asked anything, so it uses no
 * tokens and interrupts nothing. This file holds the pure parts: the rows the hook events give (services/catchUp.ts
 * reads them from the database), and what is made of them: the files Claude's edit tools changed, the commits its git
 * commands made, and the errors (a test or build command that failed, Claude stopping with an error, Claude exiting).
 */

/** One stored event, with only the fields the card needs taken out of its payload. */
export interface CatchRow {
  ts: number;
  agent: string;
  kind: string;
  summary: string;
  tool: string;
  /** Write/Edit/MultiEdit/NotebookEdit: the file it changed. */
  file: string;
  /** Bash: the command. */
  command: string;
  /** Bash that ran git and finished well: the commit lines it printed ("[branch abc1234] message"; commitLines). */
  stdout: string;
  /** A failed tool call: its error text ("Exit code 1\n…"). */
  error: string;
  /** The failure was the owner pressing Esc. */
  interrupt: boolean;
}

export interface CatchFile { path: string; edits: number; at: number }
export interface CatchCommit { hash: string; branch: string; message: string; at: number }
export type CatchErrorKind = 'test' | 'build' | 'claude';
export interface CatchError {
  kind: CatchErrorKind;
  message: string;
  /** How many times it happened in the window, and when it last did. */
  count: number;
  at: number;
  /** A failed test or build: the same command ran again later in the window and passed. */
  passedLater: boolean;
  /** A failed test or build: another command of the same kind (a narrower or different test run) passed later. */
  otherPassedLater: boolean;
}
export interface CatchStep { n: number; text: string; at: number }
export interface CatchHelper { type: string; description: string; startedAt: number; stoppedAt: number | null }
export interface CatchAnswer { id: string; question: string; at: number }

/** The whole card for one session: between `since` and `until` (server clock), each list oldest first, capped. */
export interface CatchUp {
  since: number;
  until: number;
  steps: CatchStep[];
  files: CatchFile[];
  /** How many different files were changed (the list stops at MAX_FILES). */
  fileCount: number;
  commits: CatchCommit[];
  helpers: CatchHelper[];
  answers: CatchAnswer[];
  errors: CatchError[];
}

/** Home's one line per session: the counts only. */
export interface CatchCounts { steps: number; files: number; commits: number; helpers: number; answers: number; errors: number; errorsOpen: number }

export const MAX_FILES = 200;
export const MAX_COMMITS = 50;
export const MAX_ERRORS = 20;
export const MAX_ITEMS = 60;
/** The farthest back a card may reach: events are kept 30 days. */
export const MAX_AGO_MS = 30 * 86_400_000;

/** The tools that change a file. */
export const EDIT_TOOLS: ReadonlySet<string> = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/** A commit line as git commit (and cherry-pick, revert, merge --no-ff with -m) prints it. */
const COMMIT_LINE = /^\[(detached HEAD|[^\]\s]+)(?: \(root-commit\))? ([0-9a-f]{7,40})\] (.*)$/gm;
const GIT = /(^|[\s;&|(])git(\s|$)/;

/** Only the commit lines of what a git command printed (all commitsFrom reads), one per line. */
export function commitLines(stdout: string): string {
  return stdout ? [...stdout.matchAll(COMMIT_LINE)].map((m) => m[0]).join('\n') : '';
}

const oneLine = (s: string, max: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
// Cut to 4096 characters before masking, so one huge line can never keep the masker busy.
const shown = (s: string, max: number) => oneLine(maskSecrets(s.length > 4096 ? s.slice(0, 4096) : s), max);

/** A path as the card shows it: relative to the session's folder when inside it. */
export function relPath(file: string, cwd: string): string {
  if (!file) return '';
  if (cwd && path.isAbsolute(file)) {
    const r = path.relative(cwd, file);
    if (r && !r.startsWith('..') && !path.isAbsolute(r)) return r;
  }
  return file;
}

/**
 * The files changed, by Claude or its helpers, with Write, Edit, MultiEdit or NotebookEdit (a change made from a shell
 * command, such as sed or git, isn't seen). The session's own step checklist is left out: ticking it shows as steps.
 * Each file once, with how many edits and the last one's time, in the order they were first changed.
 */
export function filesFrom(rows: CatchRow[], cwd: string, skip: ReadonlySet<string> = new Set()): { files: CatchFile[]; count: number } {
  const by = new Map<string, CatchFile>();
  for (const r of rows) {
    if (r.kind !== 'post_tool_use' || !EDIT_TOOLS.has(r.tool) || !r.file || skip.has(r.file)) continue;
    const p = relPath(r.file, cwd);
    const had = by.get(p);
    if (had) { had.edits++; had.at = Math.max(had.at, r.ts); } else by.set(p, { path: p, edits: 1, at: r.ts });
  }
  const all = [...by.values()];
  return { files: all.slice(0, MAX_FILES), count: all.length };
}

/** The commits made by the session's own git commands (Claude's or a helper's), each once, from what git printed. */
export function commitsFrom(rows: CatchRow[]): CatchCommit[] {
  const out: CatchCommit[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (r.kind !== 'post_tool_use' || r.tool !== 'Bash' || !r.stdout || !GIT.test(r.command)) continue;
    for (const m of r.stdout.matchAll(COMMIT_LINE)) {
      const hash = m[2];
      if (seen.has(hash)) continue;
      seen.add(hash);
      out.push({ hash, branch: m[1], message: shown(m[3], 200), at: r.ts });
    }
  }
  return out.slice(-MAX_COMMITS);
}

/**
 * The kind of a Bash command that failed, by the Error inbox's own rule (services/errorInbox.ts onToolFailure): a test
 * or build command that exited non-zero, not one whose tests passed while another step of the chain failed. Null for
 * anything else (a grep that found nothing is not an error).
 */
export function failedKind(command: string, error: string): 'test' | 'build' | null {
  if (!/^Exit code \d+/.test(error)) return null;
  let kind = commandKind(command);
  if (kind === 'test' && testsPassed(error)) kind = commandKinds(command).has('build') && buildFailed(error) ? 'build' : null;
  return kind;
}

/**
 * The errors: the main thread's test and build commands that failed (as the Error inbox counts them; Esc doesn't count),
 * Claude stopping with an error, and Claude exiting unexpectedly. The same error again only adds to its count. A failed
 * test or build is marked passed later when the same command (one of those that failed with it) finished well after it,
 * in the window; another command of the same kind finishing well (a different or narrower test file, say) only marks it
 * "a later run passed", and it still counts as not passed.
 */
export function errorsFrom(rows: CatchRow[], cwd: string): CatchError[] {
  const by = new Map<string, CatchError & { commands: Set<string> }>();
  const norm = (c: string) => c.replace(/\s+/g, ' ').trim();
  const add = (kind: CatchErrorKind, message: string, at: number, command = '') => {
    const key = `${kind}\n${message}`;
    const had = by.get(key);
    if (had) {
      had.count++; had.at = Math.max(had.at, at); had.passedLater = false; had.otherPassedLater = false;
      if (command) had.commands.add(norm(command));
    } else by.set(key, { kind, message, count: 1, at, passedLater: false, otherPassedLater: false, commands: new Set(command ? [norm(command)] : []) });
  };
  for (const r of rows) {
    if (r.agent !== 'main') continue;
    if (r.kind === 'tool_failure' && r.tool === 'Bash' && !r.interrupt) {
      const kind = failedKind(r.command, r.error);
      if (!kind) continue;
      const f = commandFailure(r.error, cwd);
      add(kind, shown(f.message === 'Command failed' ? `$ ${r.command}` : f.message, 300), r.ts, r.command);
    } else if (r.kind === 'post_tool_use' && r.tool === 'Bash') {
      const kinds = commandKinds(r.command);
      const same = norm(r.command);
      for (const e of by.values()) {
        if (e.kind === 'claude' || !kinds.has(e.kind) || r.ts < e.at) continue;
        if (e.commands.has(same)) e.passedLater = true; else e.otherPassedLater = true;
      }
    } else if (r.kind === 'stop_failure' || r.kind === 'cw_session_failed') {
      add('claude', shown(r.summary || (r.kind === 'stop_failure' ? 'Claude stopped with an error' : 'Claude exited unexpectedly'), 300), r.ts);
    }
  }
  return [...by.values()].map(({ commands: _c, ...e }) => e).sort((a, b) => a.at - b.at).slice(-MAX_ERRORS);
}

/** Home's counts of a card. */
export function countsOf(c: CatchUp): CatchCounts {
  return {
    steps: c.steps.length, files: c.fileCount, commits: c.commits.length, helpers: c.helpers.length, answers: c.answers.length,
    errors: c.errors.reduce((n, e) => n + e.count, 0), errorsOpen: c.errors.filter((e) => !e.passedLater).length,
  };
}
