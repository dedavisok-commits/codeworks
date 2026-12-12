import fs from 'node:fs';
import path from 'node:path';
import { hasSandbox, SAFE_PATH } from '../../lib/commandRunner.js';

/**
 * The sandbox a behaviour test (`claude plugin eval`) runs in. The test loads the mod's own hooks, and Claude Code runs
 * those as plain programs outside its own sandbox, so the whole command runs inside bubblewrap:
 *  - required: no bubblewrap, no test (fail closed);
 *  - the network is shared (the model call needs it); everything else is unshared (processes, users, IPC, host name), and the
 *    run is a new session that dies with CodeWorks;
 *  - none of the box's folders but /usr and a few plain /etc files (certificates, name lookup, users) read-only, Claude Code's
 *    program read-only, and the test's own scratch folder (the copy of the mod, the working folder, the result file)
 *    writable. No real home: HOME, /tmp and Claude Code's settings folder are memory folders that exist only inside the run;
 *  - the one file of the person's Claude Code settings it is shown is the account's login (.credentials.json), read-only, so
 *    the test can make its model calls and can't change the login. Nothing else of the settings folder is shown: no
 *    transcripts, no settings, no hooks (Claude Code's eval loads none of the person's settings or hooks for the run anyway);
 *  - a scrubbed environment: PATH, HOME, TMPDIR, a locale, CLAUDE_CONFIG_DIR (the memory folder) and claude.ai connectors off,
 *    nothing else.
 * This is what the lib/commandRunner.ts sandbox does, with the network shared; that runner never shares it, so the test keeps
 * its own arguments here instead of loosening the shared runner.
 * Not checked with a real test here (no real claude is run while building): a login that needs renewing during the test can't
 * be renewed (the file is read-only), and the test then fails with Claude Code's own words; renewing it in a session fixes that.
 */

export const EVAL_TMPFS_BYTES = 1024 * 1024 * 1024;
/** Where Claude Code's settings folder is inside the run. */
export const SANDBOX_CONFIG = '/cw-config';
export const SANDBOX_HOME = '/scratch';
/**
 * The whole environment of the run. `ENABLE_CLAUDEAI_MCP_SERVERS=false` turns off the claude.ai connectors Claude Code would fetch
 * for the login (Claude Code's MCP page, "Disable claude.ai connectors", read 2026-11-10): a tested skill or mod never reaches the
 * person's connected mail, drive or chat. The settings folder is a memory folder with only the login in it, so no user MCP server
 * is configured either (lib/evalHold.ts has the decision).
 */
export const SANDBOX_ENV: Readonly<Record<string, string>> = { PATH: SAFE_PATH, HOME: SANDBOX_HOME, TMPDIR: '/tmp', LANG: 'C.UTF-8', CLAUDE_CONFIG_DIR: SANDBOX_CONFIG, ENABLE_CLAUDEAI_MCP_SERVERS: 'false' };

export interface EvalSandboxSpec {
  /** Claude Code's real program file, and the one folder to show read-only for it. */
  exe: string; mount: string;
  /** The test's scratch folder: the only writable folder the run sees. */
  work: string;
  /** The folder the command starts in (inside `work`). */
  cwd: string;
  /** The account's login file, or null (the run then has no login and fails at its first model call). */
  credentials: string | null;
  args: readonly string[];
}

const inside = (p: string, dir: string) => p === dir || p.startsWith(dir + path.sep);

/** The account's login file for this environment, when it is a plain file (never a link). */
export function credentialsFile(env: NodeJS.ProcessEnv, home: string): string | null {
  const dir = env.CLAUDE_CONFIG_DIR && path.isAbsolute(env.CLAUDE_CONFIG_DIR) ? env.CLAUDE_CONFIG_DIR : path.join(home, '.claude');
  const f = path.join(dir, '.credentials.json');
  try { const st = fs.lstatSync(f); return st.isFile() ? f : null; } catch { return null; }
}

/** The bubblewrap arguments, or why it can't run. Pure apart from reading where /etc/resolv.conf points. */
export function evalSandboxArgs(s: EvalSandboxSpec): string[] | { problem: string } {
  for (const [what, p] of [['program', s.exe], ['program folder', s.mount], ['scratch folder', s.work], ['working folder', s.cwd]] as const) {
    if (!path.isAbsolute(p) || p.includes('\n')) return { problem: `The test's ${what} is not a plain path.` };
  }
  if (!inside(s.cwd, s.work)) return { problem: "The test's working folder is not inside its scratch folder." };
  if (!inside(s.exe, s.mount)) return { problem: "Claude Code's program is not inside the folder shown for it." };
  let resolv = '/etc/resolv.conf';
  try { resolv = fs.realpathSync('/etc/resolv.conf'); } catch { /* none: name lookup fails, and so does the run */ }
  const args = [
    '--unshare-all', '--share-net', '--die-with-parent', '--new-session',
    '--ro-bind', '/usr', '/usr', '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/sbin', '/sbin', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
  ];
  for (const f of ['/etc/alternatives', '/etc/ssl', '/etc/ca-certificates', '/etc/ld.so.cache', '/etc/hosts', '/etc/nsswitch.conf', '/etc/passwd', '/etc/group', '/etc/localtime', '/etc/host.conf', '/etc/gai.conf']) args.push('--ro-bind-try', f, f);
  args.push('--ro-bind-try', resolv, '/etc/resolv.conf');
  args.push(
    '--proc', '/proc', '--dev', '/dev',
    '--size', String(EVAL_TMPFS_BYTES), '--tmpfs', '/tmp',
    '--size', String(EVAL_TMPFS_BYTES), '--tmpfs', SANDBOX_HOME,
    '--size', String(64 * 1024 * 1024), '--tmpfs', SANDBOX_CONFIG,
  );
  if (s.credentials) args.push('--ro-bind', s.credentials, `${SANDBOX_CONFIG}/.credentials.json`);
  args.push('--ro-bind', s.mount, s.mount, '--bind', s.work, s.work, '--chdir', s.cwd, '--clearenv');
  for (const [k, v] of Object.entries(SANDBOX_ENV)) args.push('--setenv', k, v);
  args.push('--', s.exe, ...s.args);
  return args;
}

/** `bwrap` and its arguments, or why the test can't run (no bubblewrap means no test). */
export function evalSandboxCommand(s: EvalSandboxSpec, has = hasSandbox()): [string, string[]] | { problem: string } {
  if (!has) return { problem: 'bubblewrap is not installed, and a behaviour test runs only inside it.' };
  const a = evalSandboxArgs(s);
  return Array.isArray(a) ? ['bwrap', a] : a;
}
