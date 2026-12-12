import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR, STATE_DIR } from '../config.js';

/**
 * The command runner: the one place that runs a shell command CodeWorks was told to run, and the same rules for every
 * feature that does (the Done gate; the Course kit's Hand in (8), the Bake-off (44), Autograding (93), and the
 * project recipes' test command (85), which can move onto it). None of them writes a runner of its own.
 *
 * What every run gets, so a caller never has to remember it:
 * - **A timeout.** At `timeoutMs` the command's whole process group is sent SIGTERM, and SIGKILL `KILL_GRACE_MS` later.
 * - **A group of its own.** The command starts in a new process group (`detached`), so killing the group also kills what
 *   it started (a test runner's workers, a dev server a test script left behind). The group is killed again when the
 *   command ends, so nothing it started outlives the run.
 * - **Capped output.** stdout and stderr are joined in the order they came. Only the first `HEAD_BYTES` and the last
 *   `maxOutputBytes - HEAD_BYTES` bytes are kept (a failure is nearly always at the end); `truncated` says some were
 *   left out and `totalBytes` how much there was. Nothing is ever written to a file.
 * - **A scratch folder of its own.** Under bubblewrap it is a memory folder (`SCRATCH_BYTES`) that exists only inside the
 *   run, as HOME and as /tmp. Without it, a folder made in the OS temp folder (never under CodeWorks' data or state
 *   folders, which hold its keys: a run is refused if the temp folder is inside one) and removed when the run ends. A
 *   command never sees the real home folder.
 * - **A scrubbed environment:** `runnerEnv()`. Only PATH (the plain system folders), HOME (the scratch folder), a
 *   locale, a plain terminal and CI=1. No CODEWORKS_*, ANTHROPIC_*, key, token or secret variable, and no variable whose
 *   value is a path inside CodeWorks' data or state folder, whatever a caller asks for.
 * - **No input.** stdin is closed, so a command that asks a question fails at once instead of waiting.
 * - **Bubblewrap when it is installed** (`sandbox: 'auto'`, the default; 'require' refuses to run without it, which is what
 *   a feature that runs a project's commands for a person's say-so should ask for; 'off' never uses it): no network, none of
 *   the box's folders but /usr (read-only), the project folder at its own path (read-only unless `writable`, and even then
 *   the places something put there would run later stay read-only: the whole .git (an empty one for the run when the project has none), .claude, .codeworks, .husky, .vscode and .envrc; the ones the project lacks are made empty for the run and taken away after if still empty), and memory folders of limited size for HOME and
 *   /tmp. Under `prlimit` the whole run also has limits on processes, address space and the size of a file it writes. The
 *   result says whether bubblewrap was used (`sandboxed`). Without it, 'auto' runs the command as the same user with the
 *   scrubbed environment and the time limit and nothing else; say so wherever you describe what a run can reach. A run
 *   bubblewrap itself could not start comes back as a start failure (`spawnError`), never as a failing command.
 *
 * `runCommand` runs one command. `KeyedRuns` keeps the rule "one run at a time per key" (a project, a student, a
 * submission): asking for a run while one is going joins it, instead of starting a second. A caller that runs several
 * commands in turn (test, then lint) does that inside the function it hands to `KeyedRuns.start`.
 *
 * What it does not do: decide whether a command is allowed. The caller does that, and ties its approval to exactly what
 * the person was shown (the Done gate approves the text of done.md by its hash, and the files its commands run by theirs).
 * The runner runs what it is given, as the user CodeWorks runs as.
 */

/** How long after SIGTERM a command that has not stopped is sent SIGKILL. */
export const KILL_GRACE_MS = 3_000;
/** How long output still in the pipes gets to arrive after the command has ended. */
export const CLOSE_GRACE_MS = 500;
/** The default cap on kept output, and the part of it that is the start of the output (the rest is the end). */
export const MAX_OUTPUT_BYTES = 64 * 1024;
export const HEAD_BYTES = 8 * 1024;
/** No run may be given more than this (the ceiling on a timeout: ten minutes). */
export const MAX_TIMEOUT_MS = 10 * 60_000;

export interface RunSpec {
  /** The shell command line, run with `bash -c`. */
  command: string;
  /** The folder it runs in (a project folder, as its real path). */
  cwd: string;
  /** Milliseconds before the command is killed (1 s to MAX_TIMEOUT_MS; anything else is brought into that range). */
  timeoutMs: number;
  /** Most output bytes kept (default MAX_OUTPUT_BYTES; at least 1 KB). */
  maxOutputBytes?: number;
  /** Extra environment variables, added to the scrubbed ones (a name or value runnerEnv refuses is dropped). */
  env?: Record<string, string>;
  /** Bubblewrap: 'auto' (use it when installed; the default), 'require' (refuse to run without it) or 'off'. */
  sandbox?: 'auto' | 'require' | 'off';
  /** Inside bubblewrap the project folder is read-only unless this is true. (Outside it, the command can write anywhere the user can.) */
  writable?: boolean;
  /** More folders to show read-only inside bubblewrap (a toolchain outside /usr). */
  readOnly?: string[];
}

export interface RunResult {
  command: string;
  cwd: string;
  /** The exit code, or null when the command was killed by a signal or never started. */
  exitCode: number | null;
  /** The signal that ended it, when one did. */
  signal: string | null;
  /** It ran past its timeout and was killed. */
  timedOut: boolean;
  /** `opts.signal` aborted and it was killed. */
  cancelled: boolean;
  /** The command could not be started at all (a folder that is gone, no shell): why. */
  spawnError?: string;
  /** The kept output (start and end), no more than the cap. */
  output: string;
  /** Some output was left out between the start and the end that are kept. */
  truncated: boolean;
  /** Bytes the command wrote in all. */
  totalBytes: number;
  startedAt: number;
  endedAt: number;
  durationMs: number;
  /** It ran under bubblewrap (no network, only the folders listed above). */
  sandboxed: boolean;
  /** It started, ended by itself with exit code 0, and was neither timed out nor cancelled. */
  ok: boolean;
}

/** Names that never reach a command, whoever asks: CodeWorks' own, keys, tokens, secrets, sign-in material. */
const NEVER = /^(CODEWORKS_|ANTHROPIC_|CLAUDE|OPENAI_|GEMINI_|GOOGLE_|XAI_|AWS_|GH_|GITHUB_|NPM_TOKEN|SSH_|GPG_)|KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|AUTH/i;
export const SAFE_PATH = '/usr/local/bin:/usr/bin:/bin';
/**
 * Limits of a confined run: the size of its memory folders (HOME and /tmp), and (prlimit) its processes, address space and largest
 * file. The process limit is the kernel's per-user one (RLIMIT_NPROC counts every process of the user CodeWorks runs as, the
 * server's own included, hundreds of them), so it is a high ceiling against a fork bomb, not a budget for one run.
 */
export const SCRATCH_BYTES = 256 * 1024 * 1024;
export const LIMITS = { nproc: 8192, addressSpace: 16 * 1024 ** 3, fileSize: 256 * 1024 * 1024 } as const;

const realOf = (p: string): string => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const inside = (p: string, dir: string): boolean => { const a = realOf(p); const d = realOf(dir); return a === d || a.startsWith(d + path.sep); };
/** CodeWorks' own folders: nothing a command sees may be, or name, a path in them. */
const guarded = (): string[] => [DATA_DIR, STATE_DIR].filter(Boolean);
const namesGuarded = (v: string): boolean => guarded().some((d) => v.includes(d) || v.includes(realOf(d)));

/**
 * The environment a command runs with: PATH (the plain system folders), HOME and TMPDIR (the run's scratch folder), a
 * C.UTF-8 locale, a plain terminal and CI=1 (so test tools run once and exit instead of watching). `extra` is added last
 * unless a name or a value is refused (NEVER, or a value naming CodeWorks' data or state folder).
 */
export function runnerEnv(scratch: string, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = { PATH: SAFE_PATH, HOME: scratch, TMPDIR: scratch, LANG: 'C.UTF-8', TERM: 'dumb', NO_COLOR: '1', CI: '1' };
  for (const [k, v] of Object.entries(extra)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || NEVER.test(k) || typeof v !== 'string' || namesGuarded(v)) continue;
    env[k] = v;
  }
  return env;
}

let sandboxOverride: boolean | null = null;
/** Tests only: pretend bubblewrap is (true) or is not (false) installed; null puts the real answer back. */
export function setSandboxForTests(has: boolean | null): void { sandboxOverride = has; }
/** Is bubblewrap installed? */
export const hasSandbox = (): boolean => sandboxOverride ?? ['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap'].some((p) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } });

/**
 * A scratch folder for one run: in the OS temp folder, never under the data or state folder. Throws when the OS temp folder
 * is one of those (nothing is made).
 */
export function makeRunScratch(): string {
  const base = os.tmpdir();
  for (const d of guarded()) if (inside(base, d)) throw new Error(`The temp folder (${base}) is inside CodeWorks' own data, so no command is run there.`);
  return fs.mkdtempSync(path.join(base, 'cw-run-'));
}

/**
 * What stays read-only even when the project is writable: places where something put by a command would run later, outside
 * the sandbox. The whole `.git` (hooks, info, config, modules/*, worktrees, ...), a session's settings and hooks in .claude,
 * CodeWorks' own .codeworks, an editor's tasks in .vscode, husky's hooks, direnv's .envrc, the MCP servers a session would start
 * (.mcp.json), the instructions it would follow (CLAUDE.md), package and git settings (.npmrc, .gitattributes, .gitmodules). A nested
 * sub/.git folder is not covered (only the project's own).
 */
export const PROTECTED_IN_PROJECT: ReadonlyArray<{ path: string; kind: 'dir' | 'file' }> = [
  { path: '.git', kind: 'dir' }, { path: '.claude', kind: 'dir' }, { path: '.codeworks', kind: 'dir' }, { path: '.husky', kind: 'dir' },
  { path: '.vscode', kind: 'dir' }, { path: '.envrc', kind: 'file' },
  // Read by a session or a tool that starts later: MCP servers it would run, instructions it would follow, package and git settings.
  { path: '.mcp.json', kind: 'file' }, { path: 'CLAUDE.md', kind: 'file' }, { path: '.npmrc', kind: 'file' }, { path: '.gitattributes', kind: 'file' },
  { path: '.gitmodules', kind: 'file' },
];

/**
 * The protected paths of a writable project, each made to exist first (an empty folder or file, so it can be bound read-only:
 * a path that is not there yet could otherwise be created by the command and left to run later). A project with no `.git`
 * gets an empty read-only one for the run, so no repository can be made in it meanwhile. A link at a protected path, or a
 * `.git` that is a file pointing elsewhere (a linked worktree: its git folder is outside the project, where the sandbox
 * shows nothing and nothing can be protected), is a problem: the run does not start. Returns the paths to bind and the ones
 * made here (`created`: removed again by `dropCreated` when the run ends, if still empty), or says why it can't.
 */
export function ensureProtected(cwd: string): { paths: string[]; created: string[] } | { problem: string } {
  const paths: string[] = [];
  const created: string[] = [];
  try {
    for (const p of PROTECTED_IN_PROJECT) {
      const full = path.join(cwd, p.path);
      let st: fs.Stats | null = null;
      try { st = fs.lstatSync(full); } catch { /* not there yet */ }
      if (st?.isSymbolicLink()) { dropCreated(created); return { problem: `${p.path} is a link, so it can't be protected` }; }
      if (st && p.path === '.git' && st.isFile()) { dropCreated(created); return { problem: '.git is a file (a linked worktree: its git folder is outside this project), so it can\'t be protected' }; }
      if (!st) {
        if (p.kind === 'dir') fs.mkdirSync(full); else fs.writeFileSync(full, '', { flag: 'wx' });
        created.push(full);
      } else if (p.kind === 'dir' ? !st.isDirectory() : !st.isFile()) { dropCreated(created); return { problem: `${p.path} is not a plain ${p.kind === 'dir' ? 'folder' : 'file'}, so it can't be protected` }; }
      paths.push(full);
    }
  } catch (e) { dropCreated(created); return { problem: `a protected path couldn't be made: ${(e as Error).message}` }; }
  return { paths, created };
}

/**
 * Stand-ins in use by running commands: two runs on one writable project share them, so one run ending must not take away what
 * the other still has mounted (the mount would silently go). A stand-in is removed, if still empty, when the last run using it ends.
 * This is one CodeWorks process's count; two CodeWorks processes running commands in one project at once are not coordinated.
 */
const standIns = new Map<string, { n: number; made: boolean }>();
function holdStandIns(paths: string[], created: string[]): void {
  for (const p of paths) { const e = standIns.get(p) ?? { n: 0, made: false }; e.n++; if (created.includes(p)) e.made = true; standIns.set(p, e); }
}
function releaseStandIns(paths: string[]): void {
  const gone: string[] = [];
  for (const p of paths) {
    const e = standIns.get(p);
    if (!e) continue;
    if (--e.n <= 0) { standIns.delete(p); if (e.made) gone.push(p); }
  }
  dropCreated(gone);
}

/** Takes away what ensureProtected made, when it is still empty (a folder or file a person or a command filled stays). */
export function dropCreated(created: string[]): void {
  for (const f of created) {
    try { const st = fs.lstatSync(f); if (st.isDirectory()) fs.rmdirSync(f); else if (st.isFile() && st.size === 0) fs.unlinkSync(f); } catch { /* gone, or not empty */ }
  }
}

/** The bubblewrap arguments for one run: see the header. */
export function sandboxArgs(spec: Pick<RunSpec, 'command' | 'cwd' | 'writable' | 'readOnly'>, env: Record<string, string>, protectedPaths: string[] = []): string[] {
  const args = [
    '--unshare-all', '--die-with-parent', '--new-session',
    '--json-status-fd', '3', // bubblewrap writes {"exit-code": N} here when the command it ran ends: only then did the command run
    '--ro-bind', '/usr', '/usr', '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/sbin', '/sbin', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
    '--ro-bind-try', '/etc/alternatives', '/etc/alternatives', '--ro-bind-try', '/etc/ssl', '/etc/ssl', '--ro-bind-try', '/etc/ld.so.cache', '/etc/ld.so.cache',
    '--proc', '/proc', '--dev', '/dev',
    '--size', String(SCRATCH_BYTES), '--tmpfs', '/tmp',
    '--size', String(SCRATCH_BYTES), '--tmpfs', '/scratch',
    spec.writable ? '--bind' : '--ro-bind', spec.cwd, spec.cwd,
  ];
  if (spec.writable) for (const p of protectedPaths) args.push('--ro-bind', p, p); // not -try: a missing one would be a path to plant in
  for (const p of spec.readOnly ?? []) if (path.isAbsolute(p) && !guarded().some((d) => inside(p, d) || inside(d, p))) args.push('--ro-bind-try', p, p);
  args.push('--chdir', spec.cwd, '--clearenv');
  for (const [k, v] of Object.entries({ ...env, HOME: '/scratch', TMPDIR: '/tmp' })) args.push('--setenv', k, v);
  args.push('/bin/bash', '-c', spec.command);
  return args;
}

/** The command that starts a confined run: `prlimit` around bubblewrap when prlimit is installed. */
export function sandboxCommand(spec: Pick<RunSpec, 'command' | 'cwd' | 'writable' | 'readOnly'>, env: Record<string, string>, protectedPaths: string[] = [], prlimit = hasPrlimit()): [string, string[]] {
  const bw = sandboxArgs(spec, env, protectedPaths);
  if (!prlimit) return ['bwrap', bw];
  return ['prlimit', [`--nproc=${LIMITS.nproc}`, `--as=${LIMITS.addressSpace}`, `--fsize=${LIMITS.fileSize}`, '--', 'bwrap', ...bw]];
}

/** Is prlimit (util-linux) installed? */
export const hasPrlimit = (): boolean => ['/usr/bin/prlimit', '/bin/prlimit'].some((p) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } });

/** Keeps the start and the end of a stream of output, and counts the rest. */
export class OutputCap {
  private head: Buffer[] = [];
  private headLen = 0;
  private tail: Buffer[] = [];
  private tailLen = 0;
  total = 0;
  private readonly headMax: number;
  private readonly tailMax: number;
  constructor(max: number) {
    const m = Math.max(1024, Math.floor(max));
    this.headMax = Math.min(HEAD_BYTES, Math.floor(m / 4));
    this.tailMax = m - this.headMax;
  }
  add(chunk: Buffer): void {
    this.total += chunk.length;
    let rest = chunk;
    if (this.headLen < this.headMax) {
      const take = Math.min(this.headMax - this.headLen, rest.length);
      this.head.push(rest.subarray(0, take));
      this.headLen += take;
      rest = rest.subarray(take);
    }
    if (!rest.length) return;
    this.tail.push(rest);
    this.tailLen += rest.length;
    while (this.tailLen - this.tail[0].length >= this.tailMax) this.tailLen -= (this.tail.shift() as Buffer).length;
  }
  /** What was kept, and whether something in the middle was left out. */
  result(): { output: string; truncated: boolean } {
    let tail = Buffer.concat(this.tail);
    if (tail.length > this.tailMax) tail = tail.subarray(tail.length - this.tailMax);
    const head = Buffer.concat(this.head);
    const left = this.total - head.length - tail.length;
    if (left <= 0) return { output: Buffer.concat([head, tail]).toString('utf8'), truncated: false };
    return { output: `${head.toString('utf8')}\n… ${left} bytes left out …\n${tail.toString('utf8')}`, truncated: true };
  }
}

const clampMs = (ms: number): number => Math.min(MAX_TIMEOUT_MS, Math.max(1_000, Number.isFinite(ms) ? Math.floor(ms) : MAX_TIMEOUT_MS));

/** Sends `sig` to a process group; false when there is none (it ended already). */
function killGroup(pid: number | undefined, sig: NodeJS.Signals): boolean {
  if (!pid) return false;
  try { process.kill(-pid, sig); return true; } catch { return false; }
}

/**
 * Runs one command and resolves with how it ended. Never rejects: a command that could not start comes back with
 * `spawnError`. `opts.signal` aborting kills it (cancelled). `opts.onOutput` is told of each piece of output as it comes.
 */
export function runCommand(spec: RunSpec, opts: { signal?: AbortSignal; onOutput?: (text: string) => void } = {}): Promise<RunResult> {
  const startedAt = Date.now();
  const cap = new OutputCap(spec.maxOutputBytes ?? MAX_OUTPUT_BYTES);
  let sandboxed = false;
  const finish = (r: Pick<RunResult, 'exitCode' | 'signal' | 'timedOut' | 'cancelled'> & { spawnError?: string }): RunResult => {
    const endedAt = Date.now();
    const { output, truncated } = cap.result();
    return {
      command: spec.command, cwd: spec.cwd, ...r, output, truncated, totalBytes: cap.total, sandboxed, startedAt, endedAt, durationMs: endedAt - startedAt,
      ok: !r.spawnError && !r.timedOut && !r.cancelled && r.exitCode === 0,
    };
  };
  const refuse = (why: string) => Promise.resolve(finish({ exitCode: null, signal: null, timedOut: false, cancelled: false, spawnError: why }));
  if (opts.signal?.aborted) return Promise.resolve(finish({ exitCode: null, signal: null, timedOut: false, cancelled: true }));
  const mode = spec.sandbox ?? 'auto';
  sandboxed = mode !== 'off' && hasSandbox();
  if (mode === 'require' && !sandboxed) return refuse('bubblewrap is not installed, and this run needs it.');
  let guard: string[] = [];
  if (sandboxed && spec.writable) {
    const g = ensureProtected(spec.cwd);
    if ('problem' in g) return refuse(`The sandbox could not protect the project: ${g.problem}.`);
    guard = g.paths;
    holdStandIns(g.paths, g.created);
  }
  // Confined: HOME and /tmp are memory folders inside the run, nothing is made on this box. Unconfined: a folder in the OS temp folder.
  let scratch = '';
  if (!sandboxed) { try { scratch = makeRunScratch(); } catch (e) { return refuse((e as Error).message); } }
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    let status = '';
    let bwrapRan = false;
    const env = runnerEnv(scratch || '/scratch', spec.env);
    const dropScratch = () => {
      releaseStandIns(guard);
      if (scratch) { try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* left in the temp folder */ } }
    };
    try {
      if (sandboxed) {
        const [cmd, args] = sandboxCommand(spec, env, guard);
        child = spawn(cmd, args, { cwd: '/', env: { PATH: SAFE_PATH }, detached: true, stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
        child.stdio[3]?.on('data', (b: Buffer) => { status += b.toString('utf8'); if (/"exit-code"/.test(status)) bwrapRan = true; }).on('error', () => undefined);
      } else child = spawn('/bin/bash', ['-c', spec.command], { cwd: spec.cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      dropScratch();
      resolve(finish({ exitCode: null, signal: null, timedOut: false, cancelled: false, spawnError: (e as Error).message }));
      return;
    }
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    let exited = false;
    let killTimer: NodeJS.Timeout | null = null;
    let closeTimer: NodeJS.Timeout | null = null;
    const stop = () => {
      killGroup(child.pid, 'SIGTERM');
      killTimer ??= setTimeout(() => killGroup(child.pid, 'SIGKILL'), KILL_GRACE_MS);
    };
    // A command that ended by itself before the time ran out is never "timed out", whatever it left running.
    const timer = setTimeout(() => { if (exited) return; timedOut = true; stop(); }, clampMs(spec.timeoutMs));
    const onAbort = () => { if (exited) return; cancelled = true; stop(); };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const done = (r: { exitCode: number | null; signal: string | null; spawnError?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (closeTimer) clearTimeout(closeTimer);
      opts.signal?.removeEventListener('abort', onAbort);
      killGroup(child.pid, 'SIGKILL'); // whatever the command left running goes with it
      dropScratch();
      let spawnError = r.spawnError;
      if (!spawnError && sandboxed && !bwrapRan && r.exitCode !== 0 && !timedOut && !cancelled) {
        // bubblewrap never reported the command's end, so the command never ran (a mount, a folder or the program itself couldn't be
        // set up): a run that did not start, whatever the output looks like. A command that ran and failed always has its exit-code report.
        // The words are fixed: what was printed is the command's or bubblewrap's, and is kept in the output for the Done tab, not here.
        spawnError = 'The sandbox could not start, so the command did not run.';
      }
      resolve(finish({ ...r, spawnError, timedOut, cancelled }));
    };
    const take = (b: Buffer) => { cap.add(b); if (opts.onOutput) { try { opts.onOutput(b.toString('utf8')); } catch { /* a listener never breaks a run */ } } };
    child.stdout?.on('data', take);
    child.stderr?.on('data', take);
    child.on('error', (e) => done({ exitCode: null, signal: null, spawnError: e.message }));
    // The command itself ended: whatever it left running is killed now (it would hold the output pipes open), and the
    // pipes get a moment to drain; 'close' (all output read) settles it at once, else half a second after.
    child.on('exit', (code, signal) => {
      exited = true;
      killGroup(child.pid, 'SIGKILL');
      closeTimer = setTimeout(() => done({ exitCode: code, signal }), CLOSE_GRACE_MS);
    });
    child.on('close', (code, signal) => done({ exitCode: code, signal }));
  });
}

/** One run in a `KeyedRuns`. */
export interface KeyedRun<T> {
  /** A fresh id for this run. */
  id: string;
  key: string;
  startedAt: number;
  /** Resolves with what the run's function returned (rejects if it threw). */
  done: Promise<T>;
  /** False once it ended. */
  running: boolean;
  /** Aborts the run's signal: the function it was started with is expected to stop (runCommand does, and kills the group). */
  abort(): void;
}

/**
 * "One run per key": `start(key, work)` begins `work(signal, runId)` unless a run for that key is going, and then joins it
 * (`joined: true`), so a second click, a second session or a second gate check never starts a second test suite on the
 * same project. A finished run is forgotten when it ends; the caller keeps its result if it wants one.
 */
export class KeyedRuns<T> {
  private runs = new Map<string, KeyedRun<T>>();

  start(key: string, work: (signal: AbortSignal, id: string) => Promise<T>): { run: KeyedRun<T>; joined: boolean } {
    const live = this.runs.get(key);
    if (live) return { run: live, joined: true };
    const ac = new AbortController();
    const run: KeyedRun<T> = {
      id: crypto.randomBytes(6).toString('hex'), key, startedAt: Date.now(), running: true,
      done: undefined as unknown as Promise<T>, abort: () => ac.abort(),
    };
    run.done = Promise.resolve().then(() => work(ac.signal, run.id)).finally(() => {
      run.running = false;
      if (this.runs.get(key) === run) this.runs.delete(key);
    });
    run.done.catch(() => undefined); // a caller that only polls never leaves an unhandled rejection
    this.runs.set(key, run);
    return { run, joined: false };
  }

  /** The run going for `key`, or undefined. */
  current(key: string): KeyedRun<T> | undefined { return this.runs.get(key); }
  /** The run with this id, if it is still going. */
  byId(id: string): KeyedRun<T> | undefined { for (const r of this.runs.values()) if (r.id === id) return r; return undefined; }
  /** Aborts the run for `key`; false when none is going. */
  cancel(key: string): boolean { const r = this.runs.get(key); if (!r) return false; r.abort(); return true; }
  /** Aborts every run (a feature turned off, CodeWorks stopping). */
  cancelAll(): void { for (const r of this.runs.values()) r.abort(); }
  /** The runs going now (a stop that waits for the ones it cancelled). */
  all(): Array<KeyedRun<T>> { return [...this.runs.values()]; }
  get size(): number { return this.runs.size; }
}
