import fs from 'node:fs';
import path from 'node:path';
import { runCommand, type RunResult, type RunSpec } from '../../lib/commandRunner.js';
import { readFileInside } from '../../lib/safeFs.js';
import { SAFE_GIT } from '../../services/projects.js';
import { UNREADABLE_NAME } from './scan.js';

/**
 * Secret scan: the diffs a commit or a push is about to send out, read with git inside the command runner (lib/commandRunner.ts:
 * bubblewrap required, no network, the project read-only, a scrubbed environment, a time limit) and SAFE_GIT's neutralising
 * settings, so nothing a repository's own config names ever runs. Read-only: it never stages, commits or fetches, and never
 * touches the real index.
 *
 * A commit is read as everything that could go into it by the time it runs: what is staged, what is changed in tracked files,
 * and the files git does not track yet and does not ignore (the hook runs before a `git add` earlier in the same command has
 * happened, so the staged list alone would be empty). A push is read as every commit on a local branch or tag that no remote
 * has. The repository is the one the session's folder is in, found by walking up to the project; a linked worktree (a `.git`
 * file) is followed only when its git folder and its common folder are inside the project.
 */
export type Runner = (spec: RunSpec, opts?: { signal?: AbortSignal }) => Promise<RunResult>;
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The most diff text read for one action. Past it the action is refused ("split it"): a cut diff would let the rest through unread. */
export const DIFF_BYTES = 8 * 1024 * 1024;
export const GIT_MS = 20_000;
/** Untracked files: how many, how big each, and the most text in all. Past a limit the action is refused (named, never skipped quietly). */
export const MAX_UNTRACKED = 2000;
export const MAX_UNTRACKED_FILE = 4 * 1024 * 1024;
export const MAX_UNTRACKED_TOTAL = 8 * 1024 * 1024;

/**
 * --text: a file git (or a .gitattributes `binary` / `-diff`) calls binary is shown as text, so its lines are read too. The prefixes
 * are forced (with diff.noprefix and diff.mnemonicPrefix off in GIT_CONFIG below), so a repository's config can't change how a
 * `+++ b/<file>` line reads (a prefix made to look like a lockfile's name would have skipped the file).
 */
const DIFF_FLAGS = ['-U0', '--text', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/'];
/** Every change but a deletion (a deletion adds nothing): added, changed, copied, a type change, an unmerged file. */
const DIFF_FILTER = '--diff-filter=d';
const GIT_CONFIG = ['-c', 'core.quotePath=false', '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false', '-c', 'diff.relative=false'];
const realOf = (p: string): string | null => { try { return fs.realpathSync(p); } catch { return null; } };
const within = (p: string, dir: string) => p === dir || p.startsWith(dir + path.sep);

export interface Repo { top: string }

/**
 * The repository `dir` is in, found by walking up from it to `root` (the project's real path): the nearest folder with a `.git`.
 * A `.git` that is a file (a linked worktree) is followed only when the git folder it names, and that folder's common folder, are
 * inside `root`. Null: no repository inside the project. A string: why it can't be read.
 */
export function findRepo(root: string, dir: string, also: readonly string[] = []): Repo | null | string {
  if (!within(dir, root)) return 'that folder is outside the project';
  const inside = (p: string) => within(p, root) || also.some((a) => within(p, a));
  let d = dir;
  for (let i = 0; i < 64; i++) {
    const g = path.join(d, '.git');
    let st: fs.Stats | null = null;
    try { st = fs.lstatSync(g); } catch { /* none here */ }
    if (st) {
      if (st.isDirectory()) return { top: d };
      if (!st.isFile() || st.size > 4096) return `${g} is neither a folder nor a small file`;
      let text: string;
      try { text = fs.readFileSync(g, 'utf8'); } catch { return `${g} could not be read`; }
      const m = /^gitdir:\s*(.+)$/m.exec(text);
      if (!m) return `${g} does not name a git folder`;
      const gitdir = realOf(path.resolve(d, m[1].trim()));
      if (!gitdir || !inside(gitdir)) return "this copy's git folder is outside the project, which the sandbox can't read";
      try {
        const c = fs.readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim();
        const r = realOf(path.resolve(gitdir, c));
        if (!r || !inside(r)) return "this copy's main git folder is outside the project, which the sandbox can't read";
      } catch { /* no commondir: a plain git folder */ }
      return { top: d };
    }
    if (d === root) return null;
    const up = path.dirname(d);
    if (up === d || !within(up, root)) return null;
    d = up;
  }
  return null;
}

export type Diff =
  | { kind: 'diff'; text: string; /** Untracked files left unread because they are past a limit (only when the command does not stage first). */ skipped?: string[]; /** The repository's top folder git read from: the diff's file names are relative to it. */ top?: string }
  /** Nothing to read here, and why (not a git repository): the command goes as it would have. */
  | { kind: 'none'; why: string }
  /** It could not be read, so the action is refused (fail shut). */
  | { kind: 'failed'; why: string };

const shown = (names: string[]): string => `${names.slice(0, 3).map((b) => `"${b.replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 80)}"`).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;

/**
 * The untracked, not-ignored files as one pseudo-diff (every line added), so one scanner reads them like any other new file.
 * `strict` (the command stages files before it commits, or may): a file that cannot be read or is past a limit refuses the action,
 * named. Not strict: the commit takes no untracked file (git commits only what is already tracked or staged), so files past a limit
 * are left out and reported in `skipped`; a regular file that cannot be read is skipped and reported too.
 */
export async function untrackedDiff(top: string, listing: string, strict = true): Promise<Diff> {
  let names = listing.split('\0').filter(Boolean);
  const skipped: string[] = [];
  if (names.length > MAX_UNTRACKED) {
    if (strict) return { kind: 'failed', why: `there are ${names.length} files git does not track yet (the limit is ${MAX_UNTRACKED}); add the generated ones to .gitignore or commit fewer files at a time` };
    skipped.push(...names.slice(MAX_UNTRACKED));
    names = names.slice(0, MAX_UNTRACKED);
  }
  const out: string[] = [];
  let total = 0;
  const big: string[] = [];
  const unreadable: string[] = [];
  for (const rel of names) {
    const clean = /[\u0000-\u001f\u007f]/.test(rel) || rel.length > 1000;
    const name = clean ? UNREADABLE_NAME : rel;
    // The file is read through the project's file helper: each folder part opened without following a link, links refused.
    const data = readFileInside(top, rel, MAX_UNTRACKED_FILE);
    if (!data) {
      let size: number;
      try { const st = fs.lstatSync(path.join(top, rel)); if (st.isSymbolicLink() || !st.isFile()) continue; size = st.size; } catch { continue; }
      // A regular file the helper would not give (a second hard link, a file that can't be opened) is named and refuses the action.
      if (size > MAX_UNTRACKED_FILE) big.push(rel); else unreadable.push(rel);
      continue;
    }
    total += data.length;
    if (total > MAX_UNTRACKED_TOTAL) {
      if (strict) return { kind: 'failed', why: 'the files git does not track yet are too large to scan together; commit fewer at a time' };
      skipped.push(rel);
      total -= data.length;
      continue;
    }
    const head = `diff --git a/${name} b/${name}\nnew file mode 100644\n`;
    // A file that looks binary is read as text too (as git diff --text does), so a key can't hide behind a NUL byte.
    const lines = data.toString('utf8').split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    out.push(`${head}--- /dev/null\n+++ b/${name}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}\n`);
  }
  if (unreadable.length) {
    // A command that stages first could commit it: refused, named. One that stages nothing cannot, so it is skipped and reported.
    if (strict) return { kind: 'failed', why: `${shown(unreadable)} could not be read (a file with more than one hard link, or one that can't be opened), so what it holds is unknown` };
    skipped.push(...unreadable);
  }
  if (big.length) {
    if (strict) return { kind: 'failed', why: `${shown(big)} ${big.length === 1 ? 'is' : 'are'} an untracked file over 4 MB, too large to scan; add ${big.length === 1 ? 'it' : 'them'} to .gitignore or keep ${big.length === 1 ? 'it' : 'them'} out of the commit` };
    skipped.push(...big);
  }
  return { kind: 'diff', text: out.join(''), ...(skipped.length ? { skipped } : {}) };
}

export interface DiffOptions {
  /** The command stages files before it commits (git add, rm, mv, -A, `.`), or may: then untracked files past a limit refuse the action. */
  stages?: boolean;
  /** A GIT_INDEX_FILE the command sets (already checked to be inside the project): the staged changes are read from it. */
  index?: string;
  /**
   * More folders the reads may need, bound read-only into the sandbox: for an own copy (a linked worktree outside the project) the
   * project's own .git, which holds its objects, refs and the copy's worktree record. A copy's `.git` file and its common folder
   * may then point there.
   */
  bind?: string[];
  /** The git folder, work tree and common folder the command names (--git-dir, --work-tree, GIT_DIR, GIT_WORK_TREE, GIT_COMMON_DIR), checked inside the project. */
  named?: GitPaths;
}
export interface GitPaths { gitDir?: string; workTree?: string; commonDir?: string }

/**
 * Where a command that names its own git folder reads: `git rev-parse` in the sandbox, run in `dir` with the command's GIT_DIR,
 * GIT_WORK_TREE and GIT_COMMON_DIR (each already checked to be inside the project), so the repository is the one git itself would
 * use. Its work tree, git folder and common folder must all be inside the project (or a folder it may bind); otherwise, or when it
 * can't be read, the action is refused.
 */
async function resolveNamed(root: string, dir: string, named: GitPaths, bind: string[], run: Runner, signal?: AbortSignal): Promise<{ top: string; env: Record<string, string> } | Diff> {
  const env: Record<string, string> = {};
  if (named.gitDir) env.GIT_DIR = named.gitDir;
  if (named.workTree) env.GIT_WORK_TREE = named.workTree;
  if (named.commonDir) env.GIT_COMMON_DIR = named.commonDir;
  const r = await run({ command: ['git', ...SAFE_GIT, '-C', dir, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir'].map(q).join(' ') + ' 2>/dev/null', cwd: root, timeoutMs: GIT_MS, maxOutputBytes: 64 * 1024, sandbox: 'require', ...(bind.length ? { readOnly: bind } : {}), env: { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', ...env } }, signal ? { signal } : undefined);
  if (r.spawnError || r.timedOut || r.cancelled || r.truncated || r.exitCode !== 0) return { kind: 'failed', why: 'git could not tell which repository the git folder the command names is (it may be outside the project, or not a repository)' };
  const lines = r.output.split('\n').filter((l) => l.length > 0);
  if (lines.length !== 3 || lines.some((l) => !path.isAbsolute(l))) return { kind: 'failed', why: 'git could not tell which repository the git folder the command names is' };
  const inside = (p: string) => { const real = realOf(p); return !!real && (within(real, root) || bind.some((a) => within(real, a))); };
  if (!lines.every(inside)) return { kind: 'failed', why: 'the git folder or work tree the command names is outside the project' };
  const top = realOf(lines[0])!;
  return { top, env: { GIT_DIR: realOf(lines[1])!, GIT_WORK_TREE: top, GIT_COMMON_DIR: realOf(lines[2])! } };
}

export async function diffFor(root: string, dir: string, action: 'commit' | 'push', run: Runner = runCommand, signal?: AbortSignal, opts: DiffOptions = {}): Promise<Diff> {
  const bind = opts.bind ?? [];
  let top: string;
  let named: Record<string, string> = {};
  if (opts.named && (opts.named.gitDir || opts.named.workTree || opts.named.commonDir)) {
    const n = await resolveNamed(root, dir, opts.named, bind, run, signal);
    if ('kind' in n) return n;
    ({ top } = n);
    named = n.env;
  } else {
    const repo = findRepo(root, dir, bind);
    if (repo === null) return { kind: 'none', why: 'this folder is not in a git repository inside the project' };
    if (typeof repo === 'string') return { kind: 'failed', why: repo };
    ({ top } = repo);
  }
  const git = (args: string[], max = DIFF_BYTES, env?: Record<string, string>) => run({ command: ['git', ...SAFE_GIT, ...GIT_CONFIG, '-C', top, '--literal-pathspecs', ...args].map(q).join(' ') + ' 2>/dev/null', cwd: root, timeoutMs: GIT_MS, maxOutputBytes: max, sandbox: 'require', ...(bind.length ? { readOnly: bind } : {}), env: { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', ...named, ...(env ?? {}) } }, signal ? { signal } : undefined);
  const read = (r: RunResult): string | Diff => {
    if (r.spawnError) return { kind: 'failed', why: `git could not run in the sandbox (${r.spawnError.replace(/\s+/g, ' ').slice(0, 160)})` };
    if (r.timedOut || r.cancelled) return { kind: 'failed', why: 'git took too long to read the changes' };
    if (r.truncated) return { kind: 'failed', why: 'the changes are too large to scan in one go; commit or push fewer files at a time' };
    return r.output;
  };
  if (action === 'commit') {
    const parts: string[] = [];
    for (const [args, what] of [[['diff', '--cached', ...DIFF_FLAGS, DIFF_FILTER], 'the staged changes'], [['diff', ...DIFF_FLAGS, DIFF_FILTER], 'the changed files']] as const) {
      const r = await git([...args], DIFF_BYTES, what === 'the staged changes' && opts.index ? { GIT_INDEX_FILE: opts.index } : undefined);
      const t = read(r);
      if (typeof t !== 'string') return t;
      if (r.exitCode !== 0) return { kind: 'failed', why: `git could not read ${what}` };
      parts.push(t);
    }
    const listed = await git(['ls-files', '-o', '--exclude-standard', '-z'], 8 * 1024 * 1024);
    const lt = read(listed);
    if (typeof lt !== 'string') return lt;
    if (listed.exitCode !== 0) return { kind: 'failed', why: 'git could not list the files it does not track yet' };
    const u = await untrackedDiff(top, lt, opts.stages !== false);
    if (u.kind !== 'diff') return u;
    parts.push(u.text);
    return { kind: 'diff', text: parts.join('\n'), top, ...(u.skipped ? { skipped: u.skipped } : {}) };
  }
  // Every commit on any ref that is not a remote's (HEAD, a detached HEAD, branches, tags, notes, a stash...) that no remote has: what
  // a push of any of them would send, whatever refspec it names.
  const r = await git(['log', '-p', ...DIFF_FLAGS, '--diff-merges=first-parent', '--format=format:', '--all', '--not', '--remotes']);
  if (r.truncated) return { kind: 'failed', why: 'the commits not yet pushed hold more than 8 MB of changes, which is too much to scan at once (a first push of a big history?); push one branch at a time' };
  const t = read(r);
  if (typeof t !== 'string') return t;
  if (r.exitCode === 0) return { kind: 'diff', text: t, top };
  // A failing log is a failure, unless the repository has no commit at all (then there is nothing to send).
  const head = await git(['rev-parse', '--verify', '-q', 'HEAD'], 4096);
  if (!head.spawnError && !head.timedOut && head.exitCode !== 0) return { kind: 'diff', text: '', top };
  return { kind: 'failed', why: 'git could not list the commits not yet pushed' };
}

/** The files git tracks, by name. */
export async function trackedFiles(root: string, run: Runner = runCommand, signal?: AbortSignal): Promise<string[] | null> {
  const repo = findRepo(root, root);
  if (!repo || typeof repo === 'string') return null;
  const r = await run({ command: ['git', ...SAFE_GIT, '-c', 'core.quotePath=false', '-C', repo.top, '--literal-pathspecs', 'ls-files', '-z'].map(q).join(' ') + ' 2>/dev/null', cwd: root, timeoutMs: GIT_MS, maxOutputBytes: 4 * 1024 * 1024, sandbox: 'require', env: { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } }, signal ? { signal } : undefined);
  if (!r.ok || r.truncated) return null;
  return r.output.split('\0').filter(Boolean);
}

/**
 * What a git alias expands to: `git config --get-regexp '^alias\.'` read in the sandbox. Null when the config could not be read.
 * A name with no alias gives ''.
 */
export async function aliasValue(root: string, dir: string, name: string, run: Runner = runCommand, signal?: AbortSignal, bind: string[] = []): Promise<string | null> {
  const repo = findRepo(root, dir, bind);
  const top = repo && typeof repo !== 'string' ? repo.top : root;
  const r = await run({ command: ['git', ...SAFE_GIT, '-C', top, 'config', '--get-regexp', '^alias\\.'].map(q).join(' ') + ' 2>/dev/null', cwd: root, timeoutMs: GIT_MS, maxOutputBytes: 256 * 1024, sandbox: 'require', ...(bind.length ? { readOnly: bind } : {}), env: { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } }, signal ? { signal } : undefined);
  if (r.spawnError || r.timedOut || r.cancelled || r.truncated) return null;
  for (const line of r.output.split('\n')) {
    const m = /^alias\.(\S+) (.*)$/.exec(line);
    if (m && m[1].toLowerCase() === name.toLowerCase()) return m[2];
  }
  return '';
}
