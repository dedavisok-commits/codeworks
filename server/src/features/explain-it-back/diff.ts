import fs from 'node:fs';
import path from 'node:path';
import { runCommand, type RunResult, type RunSpec } from '../../lib/commandRunner.js';
import { SAFE_GIT } from '../../services/projects.js';
import { EMPTY_TREE, EMPTY_TREE_ARGS, FILTER_CONFIG_ARGS, filterDrivers, hardenedGitArgs } from '../../lib/safeGit.js';
import { redact } from '../../services/stepDetail.js';

/**
 * The diff Explain it back asks about. Made by running git through the command runner (lib/commandRunner.ts) with
 * bubblewrap REQUIRED: no sandbox, no run. A project's own git config and attributes can name programs (fsmonitor, a diff
 * driver, a pager, clean and process filters), so git never runs unconfined here, and also gets: SAFE_GIT's neutralising
 * settings, `--attr-source=<empty tree>` (no .gitattributes is read), every `filter.<name>.clean` and `.process` the repo
 * configures emptied, `--ignore-submodules`, `--literal-pathspecs` and `--no-color`. The runner gives it a scrubbed
 * environment, no network, a read-only project and a time limit; the whole build has a deadline of its own and stops when
 * the request that asked for it closes. The diff is capped, the biggest files first, whole lines that look secret are
 * masked (before anything is cut), and nothing under .codeworks/ is included.
 */

export const MAX_DIFF_BYTES = 60 * 1024;
export const MAX_FILES_LOOKED_AT = 40;
export const MAX_COMMITS = 20;
/** The whole build: every git run together. */
export const DEADLINE_MS = 60_000;
/** How many left-out file names are listed at the top of the diff file. */
const MAX_LISTED = 30;

export type DiffRange = { kind: 'uncommitted' } | { kind: 'commits'; n: number };
export type Runner = (spec: RunSpec, opts?: { signal?: AbortSignal }) => Promise<RunResult>;

export type DiffResult =
  | { ok: true; text: string; summary: string; shown: string[]; left: string[]; binary: string[] }
  | { ok: false; why: string };

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** A file name as it goes in the diff file's header: JSON-quoted, so a name can never add a line of its own. */
export const nameForHeader = (p: string) => JSON.stringify(p);

/** Whether `<cwd>/.git` is a git folder this feature can use; otherwise the plain-words reason (null: fine). */
export function gitFolderProblem(cwd: string): string | null {
  let st: fs.Stats;
  try { st = fs.lstatSync(path.join(cwd, '.git')); } catch {
    return "This folder has no .git folder of its own. Explain my work needs the project's own git folder; a git project that starts higher up (a folder inside a bigger repository) isn't supported yet.";
  }
  if (st.isSymbolicLink()) return 'The .git here is a link, so it was not read.';
  if (st.isFile()) return "This project's .git is a file pointing at a git folder elsewhere (a linked worktree or a submodule). That folder is outside the project, so the sandbox can't see it. Use the main copy of the project instead.";
  return null;
}

/** Splits at the runner's "bytes left out" marker, and drops the two half lines next to it (a half line can hide half a secret). */
export function cleanCut(output: string, truncated: boolean, sep: '\n' | '\x00'): { text: string; cut: boolean } {
  if (!truncated) return { text: output, cut: false };
  const m = /\n… \d+ bytes left out …\n/.exec(output);
  if (!m) return { text: output, cut: true };
  const head = output.slice(0, m.index);
  const tail = output.slice(m.index + m[0].length);
  const h = head.lastIndexOf(sep);
  const t = tail.indexOf(sep);
  return { text: (h >= 0 ? head.slice(0, h + 1) : '') + (t >= 0 ? tail.slice(t + 1) : ''), cut: true };
}

/** Parses `git diff --numstat -z`: "add\tdel\tpath\0", and for a rename "add\tdel\t\0old\0new\0". */
export function parseNumstat(out: string): Array<{ path: string; add: number; del: number; binary: boolean }> {
  const parts = out.split('\0');
  const files: Array<{ path: string; add: number; del: number; binary: boolean }> = [];
  for (let i = 0; i < parts.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(parts[i]);
    if (!m) continue;
    let p = m[3];
    if (p === '' && i + 2 < parts.length + 1) { p = parts[i + 2] ?? ''; i += 2; }
    if (!p) continue;
    const binary = m[1] === '-' || m[2] === '-';
    files.push({ path: p, add: binary ? 0 : Number(m[1]), del: binary ? 0 : Number(m[2]), binary });
  }
  return files;
}

export { filterDrivers } from '../../lib/safeGit.js';

/** What the range covers, in a few words. */
export const describeRange = (r: DiffRange, commits = 0) =>
  r.kind === 'uncommitted' ? 'your uncommitted changes (compared with the last commit)' : `your last ${commits || r.n} commit${(commits || r.n) === 1 ? '' : 's'}`;

const inCodeworks = (p: string) => p === '.codeworks' || p.startsWith('.codeworks/');

export async function buildDiff(cwd: string, range: DiffRange, run: Runner = runCommand, opts: { signal?: AbortSignal; deadlineMs?: number } = {}): Promise<DiffResult> {
  const ac = new AbortController();
  const stop = () => ac.abort();
  if (opts.signal?.aborted) return { ok: false, why: 'Cancelled.' };
  opts.signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => { timedOut = true; ac.abort(); }, opts.deadlineMs ?? DEADLINE_MS);
  let timedOut = false;
  try { return await build(cwd, range, run, ac.signal, () => timedOut); } finally { clearTimeout(timer); opts.signal?.removeEventListener('abort', stop); }
}

async function build(cwd: string, range: DiffRange, run: Runner, signal: AbortSignal, wasTimeout: () => boolean): Promise<DiffResult> {
  const stopped = (): DiffResult | null => (signal.aborted ? { ok: false, why: wasTimeout() ? 'Reading your changes took too long, so it was stopped. Try fewer commits.' : 'Cancelled.' } : null);
  let prefix: string[] = ['git', ...SAFE_GIT, '--literal-pathspecs'];
  const git = (args: string[], maxOutputBytes = 128 * 1024) =>
    run({ command: ['git', ...prefix.slice(1), ...args].map(q).join(' ') + ' 2>/dev/null', cwd, timeoutMs: 20_000, maxOutputBytes, sandbox: 'require', env: { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } }, { signal });
  const failed = (r: RunResult, what: string): string | null =>
    r.spawnError ? r.spawnError : r.ok ? null : `git could not ${what}${r.timedOut ? ' in time' : ''}.`;

  const head = await git(['rev-parse', '--verify', '--quiet', 'HEAD']);
  const s0 = stopped(); if (s0) return s0;
  if (head.spawnError) return { ok: false, why: head.spawnError };
  if (!head.ok) return { ok: false, why: 'This project has no git history to ask about yet. Make a commit first.' };

  // The empty tree of this repository's hash (sha1 or sha256), used for the attribute source and for a first commit.
  const emptyRun = await git(EMPTY_TREE_ARGS);
  const emptyTree = emptyRun.output.trim();
  if (!emptyRun.ok || !EMPTY_TREE.test(emptyTree)) return { ok: false, why: failed(emptyRun, 'prepare the comparison') ?? 'git could not prepare the comparison.' };
  const drivers = filterDrivers((await git(FILTER_CONFIG_ARGS)).output);
  // The one hardened prefix (lib/safeGit.ts), shared with Session blame.
  prefix = ['git', ...hardenedGitArgs(emptyTree, drivers)];
  const common = ['--no-ext-diff', '--no-textconv', '--no-color', '--ignore-submodules'];

  let spec: string[];
  let commits = 0;
  if (range.kind === 'uncommitted') spec = ['HEAD'];
  else {
    const n = Math.min(MAX_COMMITS, Math.max(1, Math.floor(range.n) || 1));
    const count = await git(['rev-list', '--count', '--first-parent', 'HEAD']);
    const bad = failed(count, 'count the commits');
    if (bad) return { ok: false, why: bad };
    const total = Number(count.output.trim());
    if (!Number.isFinite(total) || total < 1) return { ok: false, why: 'This project has no commits to ask about yet.' };
    commits = Math.min(n, total);
    spec = commits >= total ? [emptyTree, 'HEAD'] : [`HEAD~${commits}`, 'HEAD'];
  }

  const stat = await git(['diff', ...common, '--numstat', '-z', ...spec]);
  const s1 = stopped(); if (s1) return s1;
  const statBad = failed(stat, 'list the changes');
  if (statBad) return { ok: false, why: statBad };
  const statCut = cleanCut(stat.output, stat.truncated, '\x00');
  const everything = parseNumstat(statCut.text);
  const all = everything.filter((f) => !inCodeworks(f.path));
  const skippedCodeworks = everything.length - all.length;
  if (!all.length) return { ok: false, why: range.kind === 'uncommitted' ? 'There are no uncommitted changes to ask about. Pick "last commits" instead.' : 'Those commits changed no files.' };
  const text = all.filter((f) => !f.binary).sort((a, b) => (b.add + b.del) - (a.add + a.del) || (a.path < b.path ? -1 : 1));
  const binary = all.filter((f) => f.binary).map((f) => f.path);

  const shown: string[] = [];
  const left: string[] = [];
  // Why each left-out file was left out, so the header names the real reason (left keeps them all, in order).
  const overCount: string[] = [];
  const overCap: string[] = [];
  const unread: string[] = [];
  let used = 0;
  const bodies: string[] = [];
  for (const [i, f] of text.entries()) {
    if (i >= MAX_FILES_LOOKED_AT) { left.push(f.path); overCount.push(f.path); continue; }
    const d = await git(['diff', ...common, ...spec, '--', f.path], 96 * 1024);
    const s2 = stopped(); if (s2) return s2;
    if (!d.ok) { left.push(f.path); unread.push(f.path); continue; }
    // Cut first at the runner's marker (dropping the half lines beside it), then mask whole lines, so no half secret is left.
    const c = cleanCut(d.output, d.truncated, '\n');
    const body = redact(c.text).trimEnd() + (c.cut ? '\n[the middle of this file\'s diff was cut: too long]' : '') + '\n';
    // Counted in UTF-8 bytes, as the cap is named (the file is written as UTF-8): text in Chinese is 3 bytes a character.
    const bytes = Buffer.byteLength(body, 'utf8');
    if (used + bytes > MAX_DIFF_BYTES) {
      if (!shown.length) {
        // whole lines only: the last (maybe half a character) line is dropped
        const lines = Buffer.from(body, 'utf8').subarray(0, MAX_DIFF_BYTES).toString('utf8').split('\n'); lines.pop();
        bodies.push(lines.join('\n') + '\n[cut: too long]\n'); shown.push(f.path); used = MAX_DIFF_BYTES;
      } else { left.push(f.path); overCap.push(f.path); }
      continue;
    }
    bodies.push(body); shown.push(f.path); used += bytes;
  }
  const covers = describeRange(range, commits);
  const summary = `${covers}: ${all.length} file${all.length === 1 ? '' : 's'} changed${left.length ? `, ${shown.length} shown to Claude` : ''}`;
  const names = (list: string[]) => `${list.slice(0, MAX_LISTED).map(nameForHeader).join(', ')}${list.length > MAX_LISTED ? ` and ${list.length - MAX_LISTED} more` : ''}`;
  const header = [
    '# CodeWorks diff for "Explain my work"',
    `# Covers: ${covers}`,
    `# Files changed: ${all.length}. Shown below (biggest first): ${shown.length}. File names are quoted.`,
    ...(overCap.length ? [`# Left out because the diff is capped (${Math.round(MAX_DIFF_BYTES / 1024)} KB): ${names(overCap)}`] : []),
    ...(overCount.length ? [`# Left out because only the ${MAX_FILES_LOOKED_AT} most-changed files are looked at: ${names(overCount)}`] : []),
    ...(unread.length ? [`# Left out because git could not give their diff: ${names(unread)}`] : []),
    ...(binary.length ? [`# Binary files (no text to show): ${names(binary)}`] : []),
    ...(statCut.cut ? ['# The list of changed files was too long and was cut, so some files are not even listed here.'] : []),
    ...(skippedCodeworks ? ['# Files under .codeworks/ are never included.'] : []),
    ...(range.kind === 'uncommitted' ? ['# New files that are not in git yet are not included.'] : []),
    '',
  ].join('\n');
  return { ok: true, text: header + bodies.join('\n'), summary, shown, left, binary };
}
