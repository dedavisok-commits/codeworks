import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR, STATE_DIR } from '../../config.js';
import { writeTree } from '../../lib/safeTree.js';

/**
 * Runs one command written by the owner, in a sandbox, over a scratch copy of some files (a recipe's own test
 * command). One module with no recipe in it, so the shared command runner of lane 2J can take its place later.
 *
 * What it guarantees, and what it refuses:
 *  - It runs only under bubblewrap (bwrap) and only when bwrap really starts here (checked once with a real run). With no
 *    working sandbox it refuses, saying why; there is no unsandboxed run at all.
 *  - The sandbox sees /usr (read-only), a memory-backed /work holding a copy of the files (64 MB at most) and a small /tmp,
 *    no network, no other user, process or folder of this server, and no further user namespaces inside it.
 *  - The files come from a scratch folder in the OS temp folder (never under CodeWorks' data or state folders, which hold its
 *    keys), mounted read-only and copied into /work; HOME is /work; the environment is four variables.
 *  - The whole run has an overall cap: a systemd user scope (MemoryMax 1 GB, no swap, TasksMax 64), checked once with a real
 *    run. Where that can't start (no user manager or bus), the per-process limits are lowered so their product fits the
 *    server (512 MB data each, 16 tasks of the run's own: 8 GB at most per run; each run, two at once included, has its own 16). prlimit is required either way, so with
 *    neither a scope nor prlimit nothing runs.
 *  - Each process also runs under prlimit: data memory, file size, CPU time, and tasks twice over. Outside the sandbox the
 *    task limit is a high backstop over the user's current count; the run's own task limit is set inside the sandbox
 *    (sandboxArgs), where the kernel counts only the tasks of the sandbox's user namespace, so the user's other work (a
 *    busy test run, the server itself) can't use it up and make the command fail "Cannot fork".
 *  - Nothing here blocks the server: the checks run once, asynchronously (checkSandbox), and are remembered.
 *  - The whole process group is killed at the time limit, and again when the process exits (anything left behind). It does not
 *    wait for streams a child kept open: the answer is given a short grace after the process exits.
 *  - Output is cut to 4 KB.
 */

export const RUN_LIMITS = {
  timeoutMs: 60_000, graceMs: 300, outputBytes: 4096, workBytes: '64M', tmpBytes: '16M', fileBytes: 64 * 1024 ** 2, cpuSeconds: 120,
  /** The overall cap, in a systemd user scope. */
  memoryMax: '1G', tasksMax: 64,
  /**
   * Per process under the scope. `tasksOver`: the task limit set outside the sandbox counts ALL of this user's tasks, so a
   * tight headroom races the user's other work (a busy test run made bwrap fail "Resource temporarily unavailable"); it is
   * only a backstop, in both modes. The run's own cap is TasksMax (scope) or fallbackTasks, set inside the sandbox.
   */
  dataBytes: 1024 ** 3, tasksOver: 1024,
  /**
   * Per process when there is no scope: 16 x 512 MB = 8 GB at most for each run (runs at the same time each have their own). The 16 tasks are the run's own
   * (counted inside its user namespace); they were once 16 over the user's whole count, which a busy box used up
   * (on a box whose user scope never starts, full test runs failed "Cannot fork").
   */
  fallbackDataBytes: 512 * 1024 ** 2, fallbackTasks: 16,
} as const;
const SANDBOX_PATH = '/usr/local/bin:/usr/bin:/bin';

/** The environment a command gets: nothing of CodeWorks' (no CODEWORKS_*, no key paths, no tokens). */
export function scrubbedEnv(home: string): Record<string, string> {
  return { PATH: SANDBOX_PATH, HOME: home, LANG: 'C.UTF-8', TERM: 'dumb' };
}

/**
 * Arguments for bwrap: `src` (the scratch folder) read-only as /src, copied into a size-limited /work, then `command` run
 * there, all under a task limit of `tasks` set inside the sandbox (prlimit's own --nproc, which the kernel counts per user
 * namespace: only the sandbox's tasks count against it, never the rest of this user's).
 */
export function sandboxArgs(src: string, command: string, tasks: number = RUN_LIMITS.fallbackTasks): string[] {
  return [
    '--unshare-all', '--unshare-user', '--disable-userns', '--die-with-parent', '--new-session',
    '--ro-bind', '/usr', '/usr', '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/sbin', '/sbin', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
    '--ro-bind-try', '/etc/alternatives', '/etc/alternatives', '--ro-bind-try', '/etc/ssl', '/etc/ssl',
    '--proc', '/proc', '--dev', '/dev',
    '--size', String(sizeBytes(RUN_LIMITS.tmpBytes)), '--tmpfs', '/tmp',
    '--size', String(sizeBytes(RUN_LIMITS.workBytes)), '--tmpfs', '/work',
    '--ro-bind', src, '/src', '--chdir', '/work',
    '--clearenv', '--setenv', 'HOME', '/work', '--setenv', 'PATH', SANDBOX_PATH, '--setenv', 'LANG', 'C.UTF-8', '--setenv', 'TERM', 'dumb', '--setenv', 'CW_CMD', command,
    '/usr/bin/prlimit', `--nproc=${tasks}`, '--', '/bin/sh', '-c', 'cp -R /src/. /work/ && exec /bin/sh -c "$CW_CMD"',
  ];
}
function sizeBytes(s: string): number { return parseInt(s, 10) * (s.endsWith('M') ? 1024 ** 2 : s.endsWith('G') ? 1024 ** 3 : 1); }

/** How many tasks (processes and threads) this user has now: prlimit --nproc outside the sandbox counts them all, so its backstop is this plus some. */
export function userTaskCount(): number {
  const uid = process.getuid?.();
  let n = 0;
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try { if (fs.statSync(`/proc/${d}`).uid === uid) n += fs.readdirSync(`/proc/${d}/task`).length; } catch { /* gone */ }
  }
  return n;
}

/** The run's own task limit, set inside the sandbox (sandboxArgs): TasksMax under the scope, else the lower one. */
export const runTasks = (scoped: boolean): number => (scoped ? RUN_LIMITS.tasksMax : RUN_LIMITS.fallbackTasks);

/**
 * prlimit's arguments outside the sandbox for one run: lower per-process limits when there is no overall cap (no scope).
 * The task limit here is only the backstop over the user's count; the run's own is set inside (runTasks).
 */
export function limitArgs(tasks = userTaskCount(), scoped = true): string[] {
  const data = scoped ? RUN_LIMITS.dataBytes : RUN_LIMITS.fallbackDataBytes;
  return [`--nproc=${tasks + RUN_LIMITS.tasksOver}`, `--data=${data}`, `--fsize=${RUN_LIMITS.fileBytes}`, `--cpu=${RUN_LIMITS.cpuSeconds}`, '--core=0', '--nofile=1024', '--'];
}

/** systemd-run's arguments for the overall cap, before the command. */
export const scopeArgs = (): string[] => ['--user', '--scope', '--quiet', '--collect', '-p', `MemoryMax=${RUN_LIMITS.memoryMax}`, '-p', 'MemorySwapMax=0', '-p', `TasksMax=${RUN_LIMITS.tasksMax}`, '--'];
/** The environment systemd-run needs to reach this user's manager: its bus, named explicitly (a service may not have it). */
export function scopeEnv(): Record<string, string> {
  const run = `/run/user/${process.getuid?.() ?? 0}`;
  return { ...scrubbedEnv('/'), XDG_RUNTIME_DIR: run, DBUS_SESSION_BUS_ADDRESS: `unix:path=${run}/bus` };
}

/** `scoped`: the overall cap (a systemd user scope) starts here; otherwise the lower per-process limits are used. */
export type SandboxStatus = { ok: true; scoped: boolean } | { ok: false; why: string };
let status: SandboxStatus | null = null;
/** When `status` was found out. */
let statusAt = 0;
let pending: Promise<SandboxStatus> | null = null;
/** How long a failed answer is kept before the next ask checks again (a passing answer is kept for good). */
export const SANDBOX_RECHECK_MS = 60_000;
/** Tests: forget the answer, or put one in its place (null: ask again). */
export function setSandboxStatusForTests(s: SandboxStatus | null) { status = s; statusAt = Date.now(); pending = null; }

const runAsync = promisify(execFile);
const firstLine = (e: unknown) => (((e as { stderr?: string }).stderr ?? '') || (e as Error).message).trim().split('\n')[0].slice(0, 200);

/** What is known now, without waiting: null until checkSandbox has answered once. */
export function sandboxStatus(): SandboxStatus | null { return status; }

/**
 * Does the sandbox work here? bwrap and prlimit are there, bwrap really starts a sandbox (a run of `true` inside one, under
 * prlimit there as every run is: it fails
 * where the kernel or the account doesn't allow namespaces), and whether a systemd user scope with the overall cap starts.
 * Asked asynchronously, then remembered: a passing answer for good, a failed one for SANDBOX_RECHECK_MS, so a busy moment
 * or bubblewrap installed later doesn't refuse runs until CodeWorks restarts. The request that comes after a failed answer
 * has expired waits for the new check (up to about 10 s when its probes time out), and requests during that check share it.
 */
export function checkSandbox(now = Date.now()): Promise<SandboxStatus> {
  if (status && (status.ok || now - statusAt < SANDBOX_RECHECK_MS)) return Promise.resolve(status);
  pending ??= (async (): Promise<SandboxStatus> => {
    const has = (p: string[]) => p.find((x) => { try { fs.accessSync(x, fs.constants.X_OK); return true; } catch { return false; } });
    if (!has(['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap'])) return { ok: false, why: 'The sandbox program (bubblewrap) isn\'t installed on this server, so a recipe\'s test command is not run' };
    if (!has(['/usr/bin/prlimit', '/bin/prlimit'])) return { ok: false, why: 'prlimit isn\'t installed on this server, so a recipe\'s test command can\'t be limited and is not run' };
    try {
      await runAsync('bwrap', ['--unshare-all', '--ro-bind', '/usr', '/usr', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64', '/usr/bin/prlimit', `--nproc=${RUN_LIMITS.fallbackTasks}`, '--', '/usr/bin/true'], { timeout: 5000, env: scrubbedEnv('/') });
    } catch (e) {
      return { ok: false, why: `The sandbox is installed but can't start on this server (${firstLine(e)}), so a recipe's test command is not run` };
    }
    let scoped = false;
    if (has(['/usr/bin/systemd-run', '/bin/systemd-run'])) {
      try { await runAsync('systemd-run', [...scopeArgs(), '/usr/bin/true'], { timeout: 5000, env: scopeEnv() }); scoped = true; } catch { /* no user manager or bus: the lower per-process limits */ }
    }
    return { ok: true, scoped };
  })().then((s) => s, (e): SandboxStatus => ({ ok: false, why: `The sandbox check failed (${firstLine(e)}), so a recipe's test command is not run` }))
    .then((s) => { status = s; statusAt = Date.now(); pending = null; return s; });
  return pending;
}

/** A scratch folder in the OS temp folder, never under CodeWorks' data or state folders. */
export function makeCommandScratch(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-recipe-run-'));
  const real = fs.realpathSync(dir);
  const within = (root: string) => { const r = fs.existsSync(root) ? fs.realpathSync(root) : path.resolve(root); return real === r || real.startsWith(r + path.sep); };
  if (within(DATA_DIR) || within(STATE_DIR)) { fs.rmSync(dir, { recursive: true, force: true }); throw new Error("The temporary folder is inside CodeWorks' own data folders, so a recipe's command is not run"); }
  return dir;
}

/** Remove a scratch folder whatever the command did to its modes (a command can't change the read-only copy, but be sure). */
export function removeScratch(dir: string) {
  const walk = (p: string) => {
    let st: fs.Stats;
    try { st = fs.lstatSync(p); } catch { return; }
    if (st.isSymbolicLink()) return;
    try { fs.chmodSync(p, st.isDirectory() ? 0o700 : 0o600); } catch { /* not ours */ }
    if (st.isDirectory()) { try { for (const n of fs.readdirSync(p)) walk(path.join(p, n)); } catch { /* unreadable */ } }
  };
  walk(dir);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* left in the temp folder */ }
}

/** Where the process-group kill is applied. */
export const killGroup = (pid: number) => { try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ } };

export interface CommandResult { at: number; ok: boolean; exit: number | null; output: string; sandboxed: true }

/**
 * Run `command` over `files` in the sandbox. Throws (statusCode 503) when there is no working sandbox. `timeoutMs`,
 * `graceMs` and `taskBase` (the user's task count the limit is added to, instead of counting it now) are for tests.
 */
export async function runInSandbox(files: Record<string, string>, command: string, opts: { timeoutMs?: number; graceMs?: number; now?: number; taskBase?: number } = {}): Promise<CommandResult> {
  const st = await checkSandbox();
  if (!st.ok) throw Object.assign(new Error(st.why), { statusCode: 503 });
  const scratch = makeCommandScratch();
  const timeoutMs = opts.timeoutMs ?? RUN_LIMITS.timeoutMs;
  const grace = opts.graceMs ?? RUN_LIMITS.graceMs;
  try {
    writeTree(scratch, files);
    return await new Promise<CommandResult>((resolve) => {
      let out = '';
      let timedOut = false;
      let settled = false;
      // Under the overall cap when it starts here (systemd-run --scope runs the command as its own process, so the group kill
      // below still reaches it); otherwise prlimit alone, with the lower limits.
      const inner = ['prlimit', ...limitArgs(opts.taskBase ?? userTaskCount(), st.scoped), 'bwrap', ...sandboxArgs(scratch, command, runTasks(st.scoped))];
      const child = st.scoped
        ? spawn('systemd-run', [...scopeArgs(), ...inner], { cwd: scratch, env: scopeEnv(), detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
        : spawn(inner[0], inner.slice(1), { cwd: scratch, env: scrubbedEnv('/'), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const add = (b: Buffer) => { out = (out + b.toString('utf8')).slice(-RUN_LIMITS.outputBytes); };
      child.stdout.on('data', add); child.stderr.on('data', add);
      const finish = (exit: number | null, extra = '') => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (child.pid) killGroup(child.pid); // anything it left running in its group
        child.stdout.destroy(); child.stderr.destroy(); // a child that kept them open must not hold the answer
        resolve({ at: opts.now ?? Date.now(), ok: exit === 0 && !timedOut, exit, output: `${out}${timedOut ? `\n(stopped after ${Math.round(timeoutMs / 1000)} seconds)` : ''}${extra}`, sandboxed: true });
      };
      const timer = setTimeout(() => { timedOut = true; if (child.pid) killGroup(child.pid); setTimeout(() => finish(null), grace); }, timeoutMs);
      child.on('error', (e) => finish(null, `\n${e.message}`));
      child.on('exit', (code) => setTimeout(() => finish(code), grace)); // exit, then a short grace for the last output; never wait for 'close'
    });
  } finally { removeScratch(scratch); }
}
