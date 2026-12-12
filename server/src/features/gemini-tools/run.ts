import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Gemini tools: how CodeWorks runs Google's Antigravity command-line tool (agy) and the YouTube downloader (yt-dlp).
 *
 * agy runs on the owner's Google subscription through the login it saved itself: CodeWorks never reads that login, never
 * gives agy an API key, and passes no flag that loosens agy's own rules (no --dangerously-skip-permissions, --settings or
 * --mode). It is never started through lib/commandRunner.ts: that runner moves HOME and may cut the network.
 *
 * Both programs run inside bubblewrap (bwrap), with the network on and almost nothing else. agy's own rules stop it writing
 * files and running commands, but its file-reading tool could read anywhere in the home folder, and a video or a
 * description can carry instructions; so it must not see anything worth reading. The sandbox's root is empty except for:
 * /usr (read-only), a few harmless /etc files (certificates, name lookup, the user list, the time zone), /proc, /dev, an
 * empty /tmp, the run's own work folder and an empty home folder (a tmpfs). Into that home only these of agy's own files
 * are bound, by path (CodeWorks never opens them): its sign-in token (it may refresh it), its installation id, and its
 * bundled `builtin` and `bin` folders, plus a brain folder of the run's own and the run's own rules (rules.ts), read-only:
 * a settings file with the owner's deny rules and more, and a gate hook that lets through only the tools the job needs
 * (no web search, no web pages, no reading outside the work folder, so not agy's sign-in either). Its real
 * conversations, its brain folder of earlier runs, ~/.ssh, ~/.config, CodeWorks' data and every project are not there.
 * A picture agy makes lands in the run's own brain folder. The network stays on: agy must reach Google.
 */

/** What tests swap in (setProgramsForTests); nothing else changes them. */
interface Programs {
  agy: string | null;
  ytdlp: string | null;
  /** agy's own folder (~/.gemini/antigravity-cli): its files named above are bound from here. */
  agyConfigDir: string;
  retryWaitMs: number;
  /** A folder the stand-ins may read and write in the sandbox (their own folder, for their call log). */
  extraBind: string;
}
let testPrograms: Partial<Programs> | null = null;

/** For tests only: stand-in programs, a made-up agy folder and a short retry wait. null puts the real ones back. */
export function setProgramsForTests(p: Partial<Programs> | null): void {
  if (!process.env.VITEST) throw new Error('setProgramsForTests is for tests only');
  testPrograms = p;
}

/** The first runnable file named `name` in ~/.local/bin, then on PATH; null when there is none. */
function findProgram(name: string): string | null {
  const dirs = [path.join(os.homedir(), '.local', 'bin'), ...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean)];
  for (const d of dirs) {
    const f = path.join(d, name);
    try { fs.accessSync(f, fs.constants.X_OK); if (fs.statSync(f).isFile()) return f; } catch { /* not here */ }
  }
  return null;
}

export const agyPath = (): string | null => (testPrograms && 'agy' in testPrograms ? testPrograms.agy ?? null : findProgram('agy'));
export const ytdlpPath = (): string | null => (testPrograms && 'ytdlp' in testPrograms ? testPrograms.ytdlp ?? null : findProgram('yt-dlp'));
export const agyConfigDir = (): string => testPrograms?.agyConfigDir ?? path.join(os.homedir(), '.gemini', 'antigravity-cli');
/** How long to wait before the one retry when Google says it is busy. */
export const retryWaitMs = (): number => testPrograms?.retryWaitMs ?? 20_000;
/** bubblewrap, from the system's own folders only. */
export const bwrapPath = (): string | null => ['/usr/bin/bwrap', '/bin/bwrap'].find((p) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } }) ?? null;

/** Where a run's agy keeps its conversations: the run's own brain folder, inside the run's own home. */
export const brainOf = (home: string): string => path.join(home, '.gemini', 'antigravity-cli', 'brain');

/** The environment inside the sandbox: a short list of plain names, nothing of CodeWorks' own and no Google key. */
export function programEnv(home: string): Record<string, string> {
  const env: Record<string, string> = { HOME: home, PATH: '/usr/local/bin:/usr/bin:/bin', LANG: process.env.LANG || 'C.UTF-8', TMPDIR: '/tmp', NO_COLOR: '1' };
  for (const k of ['USER', 'LOGNAME', 'TZ']) { const v = process.env[k]; if (v) env[k] = v; }
  return env;
}

const realOr = (p: string): string => { try { return fs.realpathSync(p); } catch { return p; } };

/**
 * A run's sandbox. `work`: the run's work folder (made by the caller; the program starts there, bound read-write). `home`:
 * the path the home folder has inside the sandbox, an empty tmpfs there and nothing on this server, so CodeWorks never
 * makes anything in a folder a sandboxed program could have changed. `brain`: for agy, the host folder (made by the caller)
 * shown as its brain folder, where its pictures land; null for yt-dlp, which gets none of agy's files. `rules`: for agy,
 * the host folder holding the run's own rules (rules.ts writeRules), shown read-only in place of agy's settings file and
 * its global customization folder; required with `brain`.
 */
export interface Sandbox { work: string; home: string; brain: string | null; rules: string | null }

/** agy's own files shown in the sandbox, from agyConfigDir(): what it needs to sign in and work, never its other folders. */
const AGY_FILES: ReadonlyArray<[string, 'file' | 'dir', 'ro' | 'rw']> = [
  // Read-write: agy may refresh its sign-in.
  ['antigravity-oauth-token', 'file', 'rw'],
  ['installation_id', 'file', 'ro'],
  ['builtin', 'dir', 'ro'],
  ['bin', 'dir', 'ro'],
];

/** agy's settings (its deny rules) are a plain file: without them agy would run with its own looser defaults, so it isn't run. */
export function agySettingsOk(): boolean {
  try { return fs.lstatSync(path.join(agyConfigDir(), 'settings.json')).isFile(); } catch { return false; }
}

/** bwrap's arguments for `bin args` in the sandbox `sb`. Makes nothing on this server. */
export function sandboxArgs(bin: string, args: string[], sb: Sandbox): string[] {
  const a = [
    '--unshare-all', '--share-net', '--die-with-parent', '--new-session',
    '--ro-bind', '/usr', '/usr', '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/sbin', '/sbin', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
    ...(fs.existsSync('/usr/local/etc') ? ['--tmpfs', '/usr/local/etc'] : []),
    '--ro-bind-try', '/etc/ssl', '/etc/ssl', '--ro-bind-try', '/etc/ca-certificates', '/etc/ca-certificates',
    '--ro-bind-try', realOr('/etc/resolv.conf'), '/etc/resolv.conf', '--ro-bind-try', '/etc/hosts', '/etc/hosts',
    '--ro-bind-try', '/etc/nsswitch.conf', '/etc/nsswitch.conf', '--ro-bind-try', '/etc/gai.conf', '/etc/gai.conf',
    '--ro-bind-try', '/etc/host.conf', '/etc/host.conf', '--ro-bind-try', '/etc/passwd', '/etc/passwd', '--ro-bind-try', '/etc/group', '/etc/group',
    '--ro-bind-try', '/etc/localtime', '/etc/localtime', '--ro-bind-try', '/etc/ld.so.cache', '/etc/ld.so.cache',
    '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
    '--tmpfs', sb.home, '--bind', sb.work, sb.work,
  ];
  if (sb.brain) {
    if (!agySettingsOk()) throw new Error("agy's settings file is missing or not a plain file");
    if (!sb.rules) throw new Error("agy is run only with this run's own rules");
    const from = agyConfigDir();
    const to = path.join(sb.home, '.gemini', 'antigravity-cli');
    a.push('--bind', sb.brain, path.join(to, 'brain'));
    // The run's own rules, read-only, in place of agy's settings file and its global customization folder (the gate hook).
    a.push('--ro-bind', path.join(sb.rules, 'settings.json'), path.join(to, 'settings.json'));
    // agy writes its own things in ~/.gemini/config (the tmpfs home): only the gate's two files are mounted there, read-only.
    for (const f of ['hooks.json', 'cw-gate.mjs']) a.push('--ro-bind', path.join(sb.rules, 'config', f), path.join(sb.home, '.gemini', 'config', f));
    // The Node program the gate hook runs, when it is not under /usr.
    if (!process.execPath.startsWith('/usr/')) a.push('--ro-bind', process.execPath, process.execPath);
    for (const [name, kind, how] of AGY_FILES) {
      const src = path.join(from, name);
      let st: fs.Stats;
      try { st = fs.lstatSync(src); } catch { continue; }
      // A link is never followed into the sandbox.
      if (kind === 'file' ? !st.isFile() : !st.isDirectory()) continue;
      a.push(how === 'ro' ? '--ro-bind' : '--bind', src, path.join(to, name));
    }
  }
  // A program outside /usr (agy and yt-dlp in ~/.local/bin, a test's stand-in) is shown at its own path, read-only.
  if (!bin.startsWith('/usr/')) a.push('--ro-bind', bin, bin);
  const extra = testPrograms?.extraBind;
  if (extra) a.push('--bind', extra, extra);
  a.push('--chdir', sb.work, '--clearenv');
  for (const [k, v] of Object.entries(programEnv(sb.home))) a.push('--setenv', k, v);
  return [...a, '--', bin, ...args];
}

export interface RunResult { code: number | null; timedOut: boolean; stdout: string; stderr: string; failedToStart: boolean }

/**
 * Runs `bin args` (inside the sandbox when `sandbox` is given, which needs bwrap), no input, at most `timeoutMs`; then its
 * whole process group is stopped (TERM, KILL 3 s later). Output past `maxOut` (stdout) or 64 KB (stderr) is dropped, the
 * program is not stopped for it. It always settles: 2 s after the program exits even if something it left keeps its
 * output open, and at the latest 15 s past the time limit.
 */
export function runProgram(bin: string, args: string[], o: { cwd: string; timeoutMs: number; maxOut?: number; sandbox?: Sandbox }): Promise<RunResult> {
  const maxOut = o.maxOut ?? 8 * 1024 * 1024;
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let timedOut = false;
    let done = false;
    let child: ReturnType<typeof spawn>;
    try {
      let file = bin;
      let argv = args;
      if (o.sandbox) {
        const bw = bwrapPath();
        if (!bw) { resolve({ code: null, timedOut: false, stdout: '', stderr: 'bwrap is not installed', failedToStart: true }); return; }
        file = bw;
        argv = sandboxArgs(bin, args, o.sandbox);
      }
      child = spawn(file, argv, { cwd: o.cwd, env: o.sandbox ? { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' } : programEnv(os.tmpdir()), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch { resolve({ code: null, timedOut: false, stdout: '', stderr: '', failedToStart: true }); return; }
    const group = (sig: NodeJS.Signals) => { try { if (child.pid) process.kill(-child.pid, sig); } catch { /* gone */ } };
    let killTimer: NodeJS.Timeout | undefined;
    let exitTimer: NodeJS.Timeout | undefined;
    let exitCode: number | null = null;
    const timer = setTimeout(() => { timedOut = true; group('SIGTERM'); killTimer = setTimeout(() => group('SIGKILL'), 3_000); }, o.timeoutMs);
    // The backstop: whatever holds the pipes, the run ends.
    const backstop = setTimeout(() => finish(exitCode), o.timeoutMs + 15_000);
    child.stdout?.setEncoding('utf8').on('data', (d: string) => { if (out.length < maxOut) out += d.slice(0, maxOut - out.length); });
    child.stderr?.setEncoding('utf8').on('data', (d: string) => { if (err.length < 65_536) err += d.slice(0, 65_536 - err.length); });
    function finish(code: number | null, failedToStart = false): void {
      if (done) return;
      done = true;
      for (const t of [timer, killTimer, exitTimer, backstop]) if (t) clearTimeout(t);
      // Anything it left running in its group goes with it, and its pipes are let go.
      group('SIGKILL');
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve({ code, timedOut, stdout: out, stderr: err, failedToStart });
    }
    child.on('error', () => finish(null, true));
    // A program that has exited but left something holding its output (a daemon that left its group) still ends the run.
    child.on('exit', (code) => { exitCode = code; exitTimer = setTimeout(() => finish(code), 2_000); });
    child.on('close', (code) => finish(code));
  });
}

/* ---------------------------------------------- agy's stream-json output ---------------------------------------------- */

export interface AgyRun {
  conversationId: string;
  model: string;
  /** The result event's status ('SUCCESS' ...), '' when there was none. */
  status: string;
  /** Gemini's whole answer (the result event's response; the text pieces joined when there was none). */
  response: string;
  /** Every string in every event, for finding a saved picture's path (at most 2 MB in all). */
  texts: string[];
  /** The paths agy's file-reading tool opened. */
  reads: string[];
  /** The conversations of the helpers (sub-agents) this run started, such as agy's image maker. */
  subIds: string[];
}

/** Every string inside a JSON value. */
function stringsOf(x: unknown, into: string[], budget: { left: number }): void {
  if (budget.left <= 0) return;
  if (typeof x === 'string') { into.push(x); budget.left -= x.length; return; }
  if (Array.isArray(x)) { for (const y of x) stringsOf(y, into, budget); return; }
  if (x && typeof x === 'object') for (const y of Object.values(x)) stringsOf(y, into, budget);
}

/** Reads agy's `--output-format stream-json` lines (one JSON event per line; other lines are skipped). */
export function parseAgy(stdout: string): AgyRun {
  const r: AgyRun = { conversationId: '', model: '', status: '', response: '', texts: [], reads: [], subIds: [] };
  const deltas: string[] = [];
  const budget = { left: 2 * 1024 * 1024 };
  for (const line of stdout.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    let e: Record<string, unknown>;
    try { e = JSON.parse(t) as Record<string, unknown>; } catch { continue; }
    stringsOf(e, r.texts, budget);
    const obj = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
    const str = (x: unknown) => (typeof x === 'string' ? x : '');
    if (e.event === 'init') {
      r.conversationId ||= str(e.conversation_id);
      r.model ||= str(obj(e.init).model);
    } else if (e.event === 'step_update') {
      const s = obj(e.step_update);
      if (s.step_type === 'agent_response' && typeof s.text_delta === 'string') deltas.push(s.text_delta);
      const info = obj(s.tool_info);
      const subs = obj(s.subagent_info).subagents;
      if (Array.isArray(subs)) for (const x of subs) { const id = str(obj(x).conversation_id); if (id && !r.subIds.includes(id)) r.subIds.push(id); }
      if (s.step_type === 'tool' && s.state === 'DONE' && info.name === 'read_file') {
        const p = str(obj(info.parameters).Path);
        if (p) r.reads.push(p);
      }
    } else if (e.event === 'result') {
      const res = obj(e.result);
      r.status = str(res.status);
      r.response = str(res.response);
      r.conversationId ||= str(res.conversation_id);
    }
  }
  if (!r.response) r.response = deltas.join('');
  return r;
}

/**
 * Google said it has no room just now (try again in a moment): its own status words, in capitals as Google writes them,
 * never an ordinary "unavailable" in an answer.
 */
export const busyAnswer = (text: string): boolean => /\b503\b[^\n]{0,80}\bUNAVAILABLE\b|\bUNAVAILABLE\b[^\n]{0,80}\b503\b|[Nn]o capacity available/.test(text);
/** Google said the subscription's allowance is used up (no point trying again soon): its own status word. */
export const quotaAnswer = (text: string): boolean => /\bRESOURCE_EXHAUSTED\b/.test(text);

/** The pictures a run's text names under agy's folder (file:// addresses decoded), newest mention first, no repeats. */
export function imagePathsIn(texts: string[], brain: string): string[] {
  const found: string[] = [];
  const re = /(?:file:\/\/)?(\/[^\s`'"()<>[\]{}|]+?\.(?:jpe?g|png|webp))(?![\w-])/gi;
  for (const t of texts) {
    for (const m of t.matchAll(re)) {
      let p = m[1];
      try { p = decodeURIComponent(p); } catch { /* as written */ }
      p = path.normalize(p);
      if (p.startsWith(brain + path.sep) && !found.includes(p)) found.push(p);
    }
  }
  return found.reverse();
}
