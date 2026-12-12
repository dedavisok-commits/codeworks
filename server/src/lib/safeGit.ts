import { execFile } from 'node:child_process';
import { SAFE_GIT } from '../services/projects.js';

/**
 * Running git on a project without running anything the project names. A repository's own config and attributes can name
 * programs (fsmonitor, hooks, a pager, an external diff, clean and process filters, textconv drivers), and git runs them
 * when it reads a working-tree file or compares blobs. Every git run of a feature that reads a project goes through this
 * prefix (the features that do: Explain it back's diff, Session blame's line lookup):
 *  - SAFE_GIT (services/projects.ts): fsmonitor off, hooks to /dev/null, the pager `cat`, no external diff, no global
 *    attributes file, --no-pager;
 *  - `--literal-pathspecs`;
 *  - `--attr-source=<the empty tree>`: no .gitattributes from the tree or the working tree is read (the repository's own
 *    .git/info/attributes still is, which is why every filter is emptied too);
 *  - every `filter.<name>.clean` and `filter.<name>.process` the repository configures, set to nothing.
 * The callers add `--no-textconv` (and `--no-ext-diff` for a diff) to the command itself, and prefer reading committed
 * blobs (HEAD) to working-tree files.
 */

/** git's arguments for the empty tree's id of this repository's hash (sha1 or sha256). */
export const EMPTY_TREE_ARGS = ['hash-object', '-t', 'tree', '/dev/null'];
/** git's arguments for the filter drivers a repository configures. */
export const FILTER_CONFIG_ARGS = ['config', '--name-only', '--get-regexp', '^filter\\.'];
const NOT_PLAIN = /[\u0000-\u001f\u007f]/;
export const EMPTY_TREE = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** The filter drivers a repo's config names, from `git config --name-only --get-regexp '^filter\.'` output. */
export function filterDrivers(configOutput: string): string[] {
  const names = new Set<string>();
  for (const line of configOutput.split('\n')) {
    const m = /^filter\.(.+)\.(clean|smudge|process|required)$/i.exec(line.trim());
    if (m && !NOT_PLAIN.test(m[1])) names.add(m[1]);
  }
  return [...names];
}

/** The prefix every hardened git run starts with (after `git`), given the repository's empty tree and filter drivers. */
export function hardenedGitArgs(emptyTree: string, drivers: readonly string[]): string[] {
  if (!EMPTY_TREE.test(emptyTree)) throw new Error('not an empty tree id');
  return [...SAFE_GIT, '--literal-pathspecs', `--attr-source=${emptyTree}`, ...drivers.flatMap((d) => ['-c', `filter.${d}.clean=`, '-c', `filter.${d}.process=`])];
}

const ENV = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' });

function run(args: string[], cwd: string, timeoutMs: number): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    execFile('git', ['-C', cwd, ...args], { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8', env: ENV() }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0;
      resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), code });
    });
  });
}

export interface SafeGit {
  /** Runs `git <hardened prefix> <args>` in the folder; never throws (code is git's exit code, 1 for a failure to start). */
  (args: string[]): Promise<{ stdout: string; stderr: string; code: number }>;
}

/**
 * A git runner for one repository folder, its hardened prefix worked out once (the empty tree and the filter drivers, read
 * with SAFE_GIT only: neither reads a file through a filter). Null when the folder isn't a git repository git can read.
 */
export async function safeGitFor(cwd: string, timeoutMs = 10_000): Promise<SafeGit | null> {
  const empty = await run([...SAFE_GIT, ...EMPTY_TREE_ARGS], cwd, timeoutMs);
  const tree = empty.stdout.trim();
  if (empty.code !== 0 || !EMPTY_TREE.test(tree)) return null;
  const cfg = await run([...SAFE_GIT, ...FILTER_CONFIG_ARGS], cwd, timeoutMs);
  const prefix = hardenedGitArgs(tree, filterDrivers(cfg.stdout));
  return (args: string[]) => run([...prefix, ...args], cwd, timeoutMs);
}
