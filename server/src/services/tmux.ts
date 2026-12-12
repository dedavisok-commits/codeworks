import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import { TMUX_SOCKET } from '../config.js';
import { stripSidePanel } from '../lib/prompt.js';
import { lockKillServer } from './tmuxServerLock.js';

const run = promisify(execFile);

/**
 * Test runs never reach CodeWorks' own tmux server and never start a real Claude Code (server tests that started projects
 * without stubbing Sessions.start once ran `claude --model opus` on the live socket and never ended them, until the box
 * ran out of memory). Three layers:
 * vitest.config.ts gives every run a throwaway socket (test/tmuxRun.ts ends its server when the run ends); under the test
 * runner this file refuses the live socket outright and gives a session start a stand-in program in place of claude
 * (on this box and, through RemoteTmux.tmux, on another box too)
 * (the configs switch it on for every test file with CODEWORKS_TEST_CLAUDE_STAND_IN=1), or refuses the start when there
 * is no stand-in; and ./scripts/check.sh's scripts/test-session-guard.sh fails a run that left a session or a Claude behind.
 */
export const LIVE_TMUX_SOCKET = 'codeworks';

const STAND_IN_NOTE = 'CodeWorks test stand-in: a test started a session without stubbing it, so no Claude Code was run.';
/**
 * The stand-in a test run's session starts get: it says what it is, waits, and ends by itself within 15 minutes (the run's
 * teardown, test/tmuxRun.ts, ends it sooner with the run's tmux server). The test is named on standard error: it should
 * stub the start on purpose (vi.spyOn(t.ctx.sessions, 'start'), as test/newProject.test.ts does).
 */
const defaultStandIn: ClaudeStandIn = () => {
  process.stderr.write(`${STAND_IN_NOTE} Stub Sessions.start in that test (see server/test/newProject.test.ts).\n`);
  return ['sh', '-c', `printf '%s\\n' '${STAND_IN_NOTE}'; exec sleep 900`];
};

/**
 * Whether this process is part of a test run: the test runner (VITEST), or a process a test started that kept the run's
 * temp folder variable (CODEWORKS_TEST_TMP_ROOT, set only by the vitest configs). Never true in the live service.
 */
export function inTestRun(): boolean {
  return !!process.env.VITEST || !!process.env.CODEWORKS_TEST_TMP_ROOT;
}

/** In a test run, refuse CodeWorks' own tmux socket (a run without vitest.config.ts's throwaway one). */
export function refuseLiveTmuxUnderTest(socket: string): void {
  if (inTestRun() && socket === LIVE_TMUX_SOCKET) {
    throw new Error(`Refused under the test runner: tmux -L ${LIVE_TMUX_SOCKET} is CodeWorks' own tmux server. Run the tests with their config (vitest.config.ts sets CODEWORKS_TMUX_SOCKET to a throwaway socket).`);
  }
}

/** What a test session runs in place of claude: given claude's argv, the program to run instead. */
export type ClaudeStandIn = (argv: readonly string[]) => string[];
let claudeStandIn: ClaudeStandIn | null = null;

/** Tests only: what a session start runs in place of a real claude (null: the default, as below). Returns the one it replaced. */
export function setClaudeStandInForTests(f: ClaudeStandIn | null): ClaudeStandIn | null {
  if (!process.env.VITEST) throw new Error('setClaudeStandInForTests is for tests only');
  const was = claudeStandIn;
  claudeStandIn = f;
  return was;
}

const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1).replace(/\\;$/, ';');
/** One word of a program's argv that names Claude Code: the claude program (a path to it too, the native installer's
 *  .../claude/versions/<n>, or the npm package's cli.js), or claude as a command word inside a shell string. */
const namesClaude = (a: string): boolean => {
  const w = a.replace(/\\;$/, ';');
  return /^claude(\.exe)?;?$/.test(baseName(w)) || /\/claude\/versions\//.test(w) || /(^|\/)(@anthropic-ai\/)?claude-code\/cli\.[cm]?js\b/.test(w)
    || /(^|[\s/'"`;&|(])claude(\.exe)?($|[\s'"`;&|)])/.test(w);
};

/**
 * Whether an argv starts Claude Code, failing closed: any word of it names claude (namesClaude), so wrapped launches
 * count too (`sh -c 'exec "$@"' sh claude ...`, `systemd-run --scope ... claude`, `env -C dir claude`, `env -u X claude`).
 */
export function launchesClaude(argv: readonly string[]): boolean {
  return argv.some(namesClaude);
}

/**
 * The tmux commands that start a program in a pane, with their options that take a value (tmux 3.6: new-session
 * "Ac:dDe:EF:f:n:Ps:t:x:Xy:", new-window "abc:de:F:kn:PSt:", split-window "bc:de:fF:hIl:p:Pt:vZ", respawn-pane and
 * respawn-window "c:e:kt:"), by full name and alias.
 */
const PANE_COMMANDS: Record<string, string> = {
  'new-session': 'ceFfnstxy', 'new-window': 'ceFnt', 'split-window': 'ceFlpt', 'respawn-pane': 'cet', 'respawn-window': 'cet',
};
const PANE_ALIASES: Record<string, string> = { new: 'new-session', neww: 'new-window', splitw: 'split-window', respawnp: 'respawn-pane', respawnw: 'respawn-window' };

/**
 * Where one tmux command's program starts (its index), or -1 for a command that starts none. A command may be named in
 * full, by its alias, or by a prefix of its name that only it has (as tmux takes them; an ambiguous prefix tmux refuses).
 */
function programStart(cmd: readonly string[]): number {
  const name = cmd[0] ?? '';
  const prefixed = name ? Object.keys(PANE_COMMANDS).filter((f) => f.startsWith(name)) : [];
  const full = PANE_ALIASES[name] ?? (name in PANE_COMMANDS ? name : prefixed.length === 1 ? prefixed[0] : undefined);
  if (!full) return -1;
  const takesValue = PANE_COMMANDS[full];
  let i = 1;
  while (i < cmd.length) {
    const a = cmd[i];
    if (a === '--') return i + 1;
    if (!a.startsWith('-') || a.length < 2) return i;
    let j = 1;
    for (; j < a.length; j++) if (takesValue.includes(a[j])) break;
    i += j < a.length - 1 ? 1 : j === a.length - 1 ? 2 : 1;
  }
  return i;
}

/**
 * A local tmux command as a test run may send it: CodeWorks' own socket is refused, and any command in it that starts a
 * program in a pane (new-session, new-window, split-window, respawn-pane, respawn-window) whose argv names claude
 * (launchesClaude) gets a stand-in program instead. Which: one a test set (setClaudeStandInForTests); else the real
 * claude when CODEWORKS_TEST_REAL_CLAUDE is 1 (the opt-in a deliberate live test would set; the configs' claude stand-in
 * on PATH still answers a bare `claude`, so such a test names the real program by its path); else the default when
 * CODEWORKS_TEST_CLAUDE_STAND_IN is 1 (vitest.config.ts); else the start is refused. Outside a test run the arguments
 * are returned as they are.
 */
export function underTest(socket: string, rawArgs: string[]): string[] {
  if (!inTestRun()) return rawArgs;
  refuseLiveTmuxUnderTest(socket);
  // The command sequence, one tmux command at a time (a ';' argument separates them; tmuxArg escapes any other).
  const cmds: string[][] = [[]];
  for (const a of rawArgs) if (a === ';') cmds.push([]); else cmds[cmds.length - 1].push(a);
  let swapped = false;
  const out = cmds.map((cmd) => {
    const at = programStart(cmd);
    const program = at < 0 ? [] : cmd.slice(at);
    if (!launchesClaude(program)) return cmd;
    const standIn = claudeStandIn ?? (process.env.CODEWORKS_TEST_REAL_CLAUDE === '1' ? null : process.env.CODEWORKS_TEST_CLAUDE_STAND_IN === '1' ? defaultStandIn : undefined);
    if (standIn === undefined) throw new Error('Refused under the test runner: this would start a real Claude Code session. Stub it (vi.spyOn(ctx.sessions, \'start\'), as server/test/newProject.test.ts does), or run the tests with their config (vitest.config.ts gives every session start a stand-in).');
    if (standIn === null) return cmd;
    swapped = true;
    const head = cmd.slice(0, at);
    return [...head, ...(head[head.length - 1] === '--' ? [] : ['--']), ...standIn(program).map(tmuxArg)];
  });
  return swapped ? out.flatMap((c, i) => (i === 0 ? c : [';', ...c])) : rawArgs;
}

export interface TmuxSession {
  name: string; created: number; attached: number; cwd: string; command: string; dead: boolean;
  /** tmux's own id for the session ("$3"): unlike its name, never given to another session while the server runs. */
  id?: string;
}

/**
 * The part of a session name that comes from its project (see Tmux.nextName). A box's project '<box id>:<name>' becomes
 * '<box id>-<name>', so its sessions are named cw-<box id>-<name>-<n>.
 */
export function tmuxLabel(project: string): string {
  const label = project === '/' ? 'root' : project === '~' || project.startsWith('~/') ? `home${project.slice(1)}` : project;
  return label.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'session';
}

/** The first <prefix><label>-<n> not among `taken`. */
export function freeName(prefix: string, project: string, taken: ReadonlySet<string>): string {
  const safe = tmuxLabel(project);
  for (let n = 1; ; n++) if (!taken.has(`${prefix}${safe}-${n}`)) return `${prefix}${safe}-${n}`;
}

/**
 * One argument as tmux must be given it to receive it unchanged. tmux reads its own command line as a command sequence
 * (man tmux, COMMANDS): an argument that ends in ';' ends a command there, so a starting prompt "fix it;" would split
 * new-session in two. tmux's escape is a backslash right before that last ';': it takes the ';' off and turns the
 * backslash into it, whatever comes before (tried on tmux 3.6). Every other argument, a ';' anywhere but the end
 * included, reaches tmux as it is. The ';' Tmux itself puts between commands (alongWithNewSession) is never passed here.
 */
export function tmuxArg(arg: string): string {
  return arg.endsWith(';') ? `${arg.slice(0, -1)}\\;` : arg;
}

/**
 * Whether a tmux command run here failed only because no tmux server runs on its socket. tmux 3.6 says "no server running
 * on <socket>" when the socket file is left over from a server that has gone, and "error connecting to <socket> (No such
 * file or directory)" when there is no socket file at all (tried on throwaway sockets). "error connecting to ...
 * (Permission denied)" and every other failure mean CodeWorks couldn't ask, not that nothing runs. tmux exits with 1 for
 * these; a tmux that couldn't be started at all (code 'ENOENT') or was stopped never counts.
 */
export function localNoServer(err: unknown): boolean {
  const e = err as { code?: unknown; stderr?: unknown } | null;
  if (!e || e.code !== 1 || typeof e.stderr !== 'string') return false;
  return /no server running on |error connecting to .*\(No such file or directory\)/.test(e.stderr);
}

/**
 * Whether a tmux command run here failed because the tmux server shut the connection as soon as it was made: tmux 3.6
 * prints "server exited unexpectedly" and exits with 1. A server that is shutting down does that to every new connection
 * (it accepts and closes at once) until its last client has gone; one such client that never goes (a leftover terminal
 * connection of an earlier CodeWorks, whose output nobody reads) keeps it in that state for good, and then no session can
 * start (seen 2026-11-09; services/tmuxHeal.ts repairs it). A server that is only finishing its exit answers the same for a
 * moment, so one such answer is not proof of the stuck state.
 */
export function exitedUnexpectedly(err: unknown): boolean {
  const e = err as { code?: unknown; stderr?: unknown } | null;
  return !!e && e.code === 1 && typeof e.stderr === 'string' && /server exited unexpectedly/.test(e.stderr);
}

/**
 * What a tmux command may do after it failed with "server exited unexpectedly" and the socket answers again (Tmux.tmux):
 * - 'retry': run it once more. Only commands whose second run changes nothing a first run would not have: reading
 *   (list-sessions, has-session, list-panes, list-clients, display-message -p, capture-pane -p) and setting something to
 *   the same value (set-option, resize-window, load-buffer into its own named buffer).
 * - 'new-session': run it again only when the session isn't there (a refused connection made nothing); when it is, the
 *   first run made it, and it counts as done.
 * - 'kill': never run again. When the session is gone it counts as done; when it is still there the failure stands.
 * - 'never': the failure stands. send-keys and paste-buffer would type twice; anything not named here is left alone too.
 * A command line holding several commands (tmux's ';') is 'never'.
 */
export type RetryPolicy = 'retry' | 'new-session' | 'kill' | 'never';
export function retryPolicy(args: readonly string[]): RetryPolicy {
  if (args.includes(';')) return 'never';
  const [cmd, ...rest] = args;
  switch (cmd) {
    case 'list-sessions': case 'has-session': case 'list-panes': case 'list-clients': case 'list-windows': case 'show-options':
    case 'set-option': case 'resize-window': case 'load-buffer':
      return 'retry';
    case 'display-message': case 'capture-pane':
      return rest.includes('-p') ? 'retry' : 'never';
    case 'new-session': return 'new-session';
    case 'kill-session': return 'kill';
    default: return 'never';
  }
}

/** The value after `flag` (as its own argument) in a tmux command line, or undefined. */
function optionValue(args: readonly string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
}

/**
 * What Tmux asks after a command was refused ("server exited unexpectedly"): wait a moment, look again, repair tmux if it
 * stays stuck (services/tmuxHeal.ts TmuxHealer), and say whether the socket answers now (a server, or none at all).
 */
export interface RefusalHealer { afterRefusal(what: string): Promise<boolean> }

export interface TmuxOptions {
  /** The tmux socket name (-L); CodeWorks' own (config.ts TMUX_SOCKET) when left out. Tests use throwaway names. */
  socket?: string;
  /** Who repairs a stuck tmux; none (left out) means a refused command simply fails, as before. Only index.ts sets one. */
  healer?: RefusalHealer | null;
}

/**
 * How long one tmux command may take. A tmux that stopped answering would otherwise hold whoever waits on it for good,
 * such as the lock an answer to a question takes (which would then turn every later answer away).
 */
export const TMUX_TIMEOUT_MS = 20_000;

/** Thin wrapper over the tmux CLI. Every argument goes through execFile (no shell), so nothing is interpolated. */
export class Tmux {
  private readonly localSocket: string;
  private readonly healer: RefusalHealer | null;

  constructor(private bin = 'tmux', private prefix = 'cw-', private timeoutMs = TMUX_TIMEOUT_MS, opts: TmuxOptions = {}) {
    this.localSocket = opts.socket ?? TMUX_SOCKET;
    this.healer = opts.healer ?? null;
  }

  /**
   * Run one tmux command on this box. A command refused with "server exited unexpectedly" (exitedUnexpectedly) goes to
   * the healer, when there is one: it waits about a second, looks again and repairs a tmux stuck shutting down. Then the
   * command gets what its retryPolicy allows, at most one more run; otherwise the first failure is thrown as it was.
   */
  async tmux(rawArgs: string[], input?: string): Promise<string> {
    try {
      return await this.exec(rawArgs, input);
    } catch (err) {
      if (!this.healer || !exitedUnexpectedly(err)) throw err;
      return await this.afterRefusal(this.healer, rawArgs, input, err);
    }
  }

  /** The one place tmux runs here, with no repair: Tmux.tmux and its own checks after a refusal. */
  protected async exec(rawArgs: string[], input?: string): Promise<string> {
    const args = ['-L', this.localSocket, ...underTest(this.localSocket, rawArgs)];
    if (input !== undefined) {
      return await new Promise((resolve, reject) => {
        // tmux's words go on the error as the promise form puts them (exitedUnexpectedly and localNoServer read them).
        const child = execFile(this.bin, args, { maxBuffer: 64 * 1024 * 1024, timeout: this.timeoutMs }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr: String(stderr) })) : resolve(stdout)));
        child.stdin?.end(input);
      });
    }
    const { stdout } = await run(this.bin, args, { maxBuffer: 64 * 1024 * 1024, timeout: this.timeoutMs });
    return stdout;
  }

  private async afterRefusal(healer: RefusalHealer, rawArgs: string[], input: string | undefined, err: unknown): Promise<string> {
    const policy = retryPolicy(rawArgs);
    if (!(await healer.afterRefusal(`tmux ${rawArgs[0] ?? ''}`.trim()))) throw err;
    if (policy === 'retry') return await this.exec(rawArgs, input);
    if (policy === 'new-session') {
      const name = optionValue(rawArgs, '-s');
      const there = name === undefined ? null : await this.exists(`=${name}`);
      if (there === false) return await this.exec(rawArgs, input);
      if (there === true) return '';
      throw err;
    }
    if (policy === 'kill') {
      const target = optionValue(rawArgs, '-t');
      if (target !== undefined && (await this.exists(target)) === false) return '';
    }
    throw err;
  }

  /** Whether tmux has this session (target as tmux takes it: "=name" or "$3"); null when tmux couldn't say. */
  private async exists(target: string): Promise<boolean | null> {
    try {
      await this.exec(['has-session', '-t', target]);
      return true;
    } catch (e) {
      if (localNoServer(e)) return false;
      const x = e as { code?: unknown; stderr?: unknown };
      return x.code === 1 && typeof x.stderr === 'string' && /can't find session/.test(x.stderr) ? false : null;
    }
  }

  async list(): Promise<TmuxSession[]> {
    let out: string;
    try {
      out = await this.tmux(['list-sessions', '-F', '#{session_name}\t#{session_created}\t#{session_attached}\t#{pane_current_path}\t#{pane_current_command}\t#{pane_dead}\t#{session_id}']);
    } catch (err) {
      if (this.listFailureIsEmpty(err)) return []; // no server running
      throw err;
    }
    return out.trim().split('\n').filter(Boolean).map((l) => {
      const [name, created, attached, cwd, command, dead, id] = l.split('\t');
      return { name, created: Number(created) * 1000, attached: Number(attached), cwd, command, dead: dead === '1', ...(id && /^\$\d+$/.test(id) ? { id } : {}) };
    }).filter((s) => s.name.startsWith(this.prefix));
  }

  /**
   * Whether a failed list-sessions means "no sessions": only when tmux itself answered that no server runs on the socket
   * (localNoServer). Any other failure (tmux busy or slow, the box out of processes, a socket CodeWorks may not open, tmux
   * missing) is thrown on, so reconcile never takes one failed check for every session having ended. A box reached over
   * SSH (remote/tmux.ts) has its own test, since its failures come back through SSH.
   */
  protected listFailureIsEmpty(err: unknown): boolean { return localNoServer(err); }

  async has(name: string): Promise<boolean> {
    // A tmux too slow to answer says nothing about the session: only its own "no" ends a Terminal window for good.
    try { await this.tmux(['has-session', '-t', `=${name}`]); return true; } catch (e) { return (e as { killed?: boolean }).killed === true; }
  }

  /**
   * Next free name cw-<project>-<n>. A folder outside the projects is labelled by its path (lib/normalize.ts projectOf):
   * "~" → cw-home-<n>, "~/wip" → cw-home-wip-<n>, "/etc/apache2" → cw-etc-apache2-<n>, "/" → cw-root-<n>.
   */
  async nextName(project: string): Promise<string> {
    const existing = new Set((await this.list()).map((s) => s.name));
    return freeName(this.prefix, project, existing);
  }

  async create(name: string, cwd: string, argv: string[], env: Record<string, string> = {}): Promise<void> {
    // Every value here goes through tmuxArg, so one ending in ';' (a prompt, a folder) can't end new-session early.
    const envArgs = Object.entries(env).flatMap(([k, v]) => ['-e', tmuxArg(`${k}=${v}`)]);
    await this.tmux(['new-session', '-d', '-s', tmuxArg(name), '-x', '200', '-y', '50', '-c', tmuxArg(cwd), ...envArgs, '--', ...argv.map(tmuxArg), ...this.alongWithNewSession(name)]);
    // Per-session options: browser handles mouse selection; newest client sets the size until a CodeWorks terminal sizes
    // the window (TermSizes in termBridge.ts: its resize-window switches the window to manual); keep a big history.
    for (const [k, v] of [['mouse', 'off'], ['history-limit', '10000'], ['status', 'off'], ['remain-on-exit', 'on'], ['window-size', 'latest'], ['set-clipboard', 'on']] as const) {
      await this.tmux(['set-option', '-t', name, k, v]).catch(() => undefined);
    }
    // The server refuses kill-server from now on (tmuxServerLock.ts), set again with every session in case it was undone
    // (a box's RemoteTmux leaves its server as it was).
    await this.lockKillServer();
  }

  /** Make this tmux server refuse kill-server (tmuxServerLock.ts). Never throws; false when tmux didn't take it. */
  async lockKillServer(): Promise<boolean> {
    return await lockKillServer((args) => this.tmux(args));
  }

  /**
   * tmux commands run in the same tmux call as new-session (after a ';' argument), so they take effect before the server
   * handles anything else, such as the new program exiting. None on this box (create sets its options one by one after);
   * a box's RemoteTmux sets remain-on-exit there.
   */
  protected alongWithNewSession(_name: string): string[] { return []; }

  async kill(name: string): Promise<void> {
    await this.tmux(['kill-session', '-t', `=${name}`]);
  }

  /**
   * Kill the tmux session with this id (TmuxSession.id, "$3"), never by name: a session that took a freed name after
   * the list was read is another session, with another id, and is left alone.
   */
  async killId(id: string): Promise<void> {
    if (!/^\$\d+$/.test(id)) throw new Error(`Not a tmux session id: ${id}`);
    await this.tmux(['kill-session', '-t', id]);
  }

  /** Send named keys (Enter, Escape, Up, Down, 1, 2...; ';' too, through tmuxArg). Literal text should use paste(). */
  async sendKeys(name: string, keys: string[]): Promise<void> {
    for (const k of keys) await this.tmux(['send-keys', '-t', `=${name}:`, tmuxArg(k)]);
  }

  /** Paste arbitrary text through a tmux buffer, using bracketed paste when the app asked for it (-p). */
  async paste(name: string, text: string): Promise<void> {
    const buf = `cw-${crypto.randomBytes(6).toString('hex')}`;
    await this.tmux(['load-buffer', '-b', buf, '-'], text);
    await this.tmux(['paste-buffer', '-d', '-p', '-b', buf, '-t', `=${name}:`]);
  }

  /** Scrollback plus the visible screen, with escape sequences (-e) so colors survive. */
  async capture(name: string, lines = 10000, escapes = true): Promise<string> {
    const args = ['capture-pane', '-p', '-J', '-S', `-${lines}`, '-t', `=${name}:`];
    if (escapes) args.splice(1, 0, '-e');
    return await this.tmux(args);
  }

  /**
   * Last visible lines of the pane, plain text: used to read prompt dialogs. Claude Code's diff panel, drawn beside the
   * conversation on the same rows, is cut off first (lib/prompt.ts stripSidePanel): every reader of the screen wants the
   * conversation's own rows.
   */
  async screen(name: string): Promise<string> {
    return stripSidePanel(await this.tmux(['capture-pane', '-p', '-t', `=${name}:`]));
  }

  /**
   * The visible screen as plain text with the lines tmux itself wrapped joined again (-J): a line drawn before the pane
   * got narrower reads as it was drawn (the sign-in helper joins Claude Code's own line breaks, services/signinHelper.ts).
   */
  async screenJoined(name: string): Promise<string> {
    return await this.tmux(['capture-pane', '-p', '-J', '-t', `=${name}:`]);
  }
}

