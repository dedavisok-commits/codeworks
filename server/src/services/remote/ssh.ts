import { spawn as spawnChild, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { createHash } from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { STATE_DIR } from '../../config.js';
import { ensureKey, keyPath, knownHostsName, knownHostsPath } from './keys.js';
import { isOffLimitsIp, namesOffLimits, offLimitsMessage } from './offLimits.js';
import { shJoin } from './quote.js';

/**
 * One box on the LAN, reached over SSH (build contracts). CodeWorks holds one connection per
 * box (an ssh "master", -M -N) and runs every command through it, so a command costs no new login. The master is started
 * detached in its own process group with no pipes back to CodeWorks, so it outlives a restart of CodeWorks
 * (codeworks.service has KillMode=process); on start CodeWorks asks it `-O check` and starts a new one only when it's gone.
 *
 * One-way: CodeWorks only reaches into a box, and nothing
 * on a box ever gets a path back to this server. Every ssh command line carries NO_FORWARDING (no ssh config file, every
 * forward cleared, no agent, no X11, no tunnel, no local command, no Kerberos credentials handed over), and
 * checkSshArgv() refuses, before anything is started, any command line that asks for a forward or lacks those options.
 *
 * The off-limits check and the connection use the same address: connect() looks the box's address up once (an IP is
 * taken as it is), refuses when any answer is off limits, and hands ssh the IP it checked, never the name, so a name
 * whose answer changes between the check and ssh's own lookup can't take ssh somewhere unchecked. HostKeyAlias keeps the
 * box's host key filed under the address as typed (known_hosts as before), and CheckHostIP=no keeps ssh from filing it
 * under the IP too. Each connect looks the name up and checks it again.
 */

/**
 * The options every ssh command line CodeWorks builds carries. -F /dev/null: no ~/.ssh/config or /etc/ssh/ssh_config, so
 * neither a Host alias nor a forward set up there can apply (and a box's name can't be sent somewhere other than the
 * address the off-limits check looked at).
 */
export const NO_FORWARDING: readonly string[] = Object.freeze([
  '-F', '/dev/null',
  '-o', 'ClearAllForwardings=yes',
  '-o', 'ForwardAgent=no',
  '-o', 'ForwardX11=no',
  '-o', 'PermitLocalCommand=no',
  '-o', 'Tunnel=no',
  '-o', 'GSSAPIDelegateCredentials=no',
]);

/** Thrown by checkSshArgv: the command line would give a box a path back (or can't be read), so it never runs. */
export class ForwardingRefused extends Error {
  constructor(detail: string) {
    super(`CodeWorks never opens a path back from a box (${detail}); the ssh command was not run`);
    this.name = 'ForwardingRefused';
  }
}

/** ssh's one-letter options that take a value (OpenSSH 10 `ssh -h`); SSH_PLAIN_FLAGS are the ones that take none. */
const SSH_VALUE_FLAGS = new Set('BbcDEeFIiJLlmOoPpQRSWw');
const SSH_PLAIN_FLAGS = new Set('46AaCfGgKkMNnqsTtVvXxYy');
/**
 * Flags that forward something: -R/-L/-D ports, -W stdio, -w a tunnel, -A the agent, -X/-Y X11, -J a jump host, -K the
 * Kerberos (GSSAPI) credentials (a -K wins over GSSAPIDelegateCredentials=no, whatever their order).
 */
const FORWARD_FLAGS = new Set('RLDWwAXYJK');
/** -o options refused whatever their value. */
const REFUSED_OPTIONS = new Set(['localforward', 'remoteforward', 'dynamicforward', 'localcommand', 'tunneldevice', 'proxyjump', 'include', 'gatewayports', 'forwardx11trusted']);
/** -o options that must be on every command line, with exactly this value. */
const REQUIRED_OPTIONS: Record<string, string> = { clearallforwardings: 'yes', forwardagent: 'no', forwardx11: 'no', permitlocalcommand: 'no', tunnel: 'no', gssapidelegatecredentials: 'no' };
/** -o options allowed only with these values. ProxyCommand=false is how a command is kept to the held connection. */
const LIMITED_OPTIONS: Record<string, string[]> = { proxycommand: ['false'], controlmaster: ['no'] };
/** The control commands (-O) CodeWorks uses; `-O forward`, `-O proxy` and the rest are refused. */
const CONTROL_COMMANDS = new Set(['check', 'exit']);

/**
 * The one check every ssh argv passes through before it is spawned (here and in remote/manager.ts). It reads the
 * options the way ssh's getopt does, up to "--", and throws ForwardingRefused when one would forward anything (-R -L -D
 * -W -w -A -X -Y -J -K; LocalForward, RemoteForward, DynamicForward, a ForwardAgent, ForwardX11, Tunnel,
 * PermitLocalCommand or GSSAPIDelegateCredentials other than no, LocalCommand, ProxyJump, a ProxyCommand other than
 * false, Include; -O forward), when a config file other than /dev/null would be read, or when any of NO_FORWARDING's
 * options is missing. The destination must come right after "--" (CodeWorks always puts one there): OpenSSH goes on
 * reading options after the destination unless "--" came first (`ssh ... u@h -A` turns agent forwarding on), so a
 * command line whose first word that isn't an option has no "--" before it is refused rather than read further. A guard
 * against a future change: nothing CodeWorks builds today trips it.
 */
export function checkSshArgv(argv: readonly string[]): void {
  const seen = new Map<string, string>();
  let config: string | null = null;
  const option = (raw: string) => {
    const m = /^\s*([A-Za-z0-9]+)(?:\s*=\s*|\s+|$)(.*)$/s.exec(raw);
    if (!m) throw new ForwardingRefused(`unreadable option "${raw}"`);
    const name = m[1]!;
    const key = name.toLowerCase();
    const value = m[2]!.trim().replace(/^"(.*)"$/s, '$1').trim().toLowerCase();
    if (REFUSED_OPTIONS.has(key)) throw new ForwardingRefused(`option ${name}`);
    const must = REQUIRED_OPTIONS[key];
    if (must !== undefined && value !== must) throw new ForwardingRefused(`option ${name}=${value}`);
    const limited = LIMITED_OPTIONS[key];
    if (limited && !limited.includes(value)) throw new ForwardingRefused(`option ${name}=${value}`);
    // ssh keeps the first value it is given; a second, different one is refused rather than reasoned about.
    if (seen.has(key) && seen.get(key) !== value) throw new ForwardingRefused(`option ${name} given twice`);
    seen.set(key, value);
  };
  let endOfOptions = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--') {
      if (i + 1 >= argv.length) throw new ForwardingRefused('no destination after "--"');
      endOfOptions = true;
      break;
    }
    // ssh would read the options after this word too: everything after "--" is the only safe place for it.
    if (a === '-' || !a.startsWith('-')) throw new ForwardingRefused(`"${a}" comes before "--"`);
    for (let j = 1; j < a.length; j++) {
      const f = a[j]!;
      if (FORWARD_FLAGS.has(f)) throw new ForwardingRefused(`-${f}`);
      if (SSH_PLAIN_FLAGS.has(f)) continue;
      if (!SSH_VALUE_FLAGS.has(f)) throw new ForwardingRefused(`unknown option -${f}`);
      let value = a.slice(j + 1);
      if (!value) {
        if (i + 1 >= argv.length) throw new ForwardingRefused(`-${f} without its value`);
        value = argv[++i]!;
      }
      if (f === 'o') option(value);
      else if (f === 'F') {
        if (value !== '/dev/null') throw new ForwardingRefused(`-F ${value}`);
        config = value;
      } else if (f === 'O' && !CONTROL_COMMANDS.has(value)) throw new ForwardingRefused(`-O ${value}`);
      break;
    }
  }
  if (!endOfOptions) throw new ForwardingRefused('no "--" before the destination');
  if (config !== '/dev/null') throw new ForwardingRefused('no -F /dev/null');
  for (const [key, must] of Object.entries(REQUIRED_OPTIONS)) {
    if (seen.get(key) !== must) throw new ForwardingRefused(`no ${key}=${must}`);
  }
}

/** The fields of a Box (remote/boxes.ts) this layer needs. */
export interface SshTarget {
  id: string;
  address: string;
  user: string;
  sshPort: number;
}

/** The box can't be reached: ssh itself failed (exit 255), it timed out, or there is no held connection. */
export class HostUnreachable extends Error {
  constructor(public boxId: string, public detail: string) {
    super(`Box ${boxId} can't be reached${detail ? `: ${detail}` : ''}`);
    this.name = 'HostUnreachable';
  }
}

/** The box was reached and the command ran, but it failed (any non-zero exit other than ssh's own 255). */
export class RemoteCommandError extends Error {
  constructor(public boxId: string, public exitCode: number, public stderr: string, public stdout = '') {
    super(`Command on box ${boxId} failed (exit ${exitCode})${stderr.trim() ? `: ${lastLine(stderr)}` : ''}`);
    this.name = 'RemoteCommandError';
  }
}

/** Refused before any connection: the box is on the list of boxes CodeWorks never connects to (remote/offLimits.ts). */
export class BoxOffLimits extends Error {
  constructor() { super(offLimitsMessage()); this.name = 'BoxOffLimits'; }
}

export interface SshBoxOptions {
  /** The ssh program (tests pass a stand-in). */
  sshBin?: string;
  /** Where the control socket and the key live (tests point these at a temp folder). */
  statePaths?: { stateDir?: string; keyFile?: string; knownHosts?: string };
  /** How long ensureConnected waits for a new master before giving up. */
  connectWaitMs?: number;
  /** Name lookup for the off-limits check and the connection, which use its answer (tests pass a fake). */
  lookup?: (host: string) => Promise<string[]>;
  /** The most output run() keeps before it stops the command (64 MiB; tests pass less). */
  maxOutputBytes?: number;
}

interface ExecResult {
  code: number | null;
  /** The signal that ended ssh, when one did (code is null then). */
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  /** Stopped by exec's own timer. */
  timedOut: boolean;
  /** Stopped because its output passed maxOutputBytes. */
  tooBig: boolean;
}

export interface BoxStatus { connected: boolean; lastError: string | null; since: number | null }

/**
 * A Unix socket path is limited to 107 bytes on Linux, and ssh first binds the control socket under a temporary name 17
 * bytes longer (<ctl>.<16 random letters>), so the control path itself must stay within 90.
 */
export const MAX_CTL_PATH = 90;

/**
 * The control socket's and log's base name: the box id plus 6 hex digits of a hash of where it points
 * (user@address:sshPort). A box whose address, user or port change gets a new name, so a master still held to the old
 * target (one a restart of CodeWorks didn't see end) is never mistaken for the new box's connection. Before the one-way
 * revision the hash also held the report port, so a master left by that build (still carrying its -R) never matches a
 * current name, and remote/manager.ts clearStaleSockets ends it.
 */
export function ctlBaseName(box: SshTarget): string {
  const h = createHash('sha256').update(`${box.user}@${box.address}:${box.sshPort}`).digest('hex').slice(0, 6);
  return `${box.id}-${h}`;
}

function lastLine(text: string): string {
  return text.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? '';
}

export class SshBox {
  readonly sshBin: string;
  readonly ctlPath: string;
  private readonly logPath: string;
  private readonly keyFile: string | undefined;
  private readonly knownHosts: string;
  private readonly connectWaitMs: number;
  private readonly lookup?: (host: string) => Promise<string[]>;
  private readonly maxOutputBytes: number;
  private connecting: Promise<void> | null = null;
  /**
   * The IP the last connect looked up and checked; every ssh command line goes to it (null before a connect, and after
   * a connect whose answer was off limits). A connect replaces it only once its own lookup has been checked.
   */
  private checkedIp: string | null = null;
  private state: BoxStatus = { connected: false, lastError: null, since: null };

  constructor(readonly box: SshTarget, opts: SshBoxOptions = {}) {
    // The destination goes on ssh's command line after "--", but a user or address starting with "-" or holding "@" or
    // spaces could still change what ssh connects to; remote/boxes.ts checks these too, this is the last line.
    if (!/^[a-z_][a-z0-9_.-]*$/i.test(box.user) || box.user === 'root') throw new Error(`Bad box user: ${box.user}`);
    if (!/^[A-Za-z0-9_.:%-]+$/.test(box.address) || box.address.startsWith('-')) throw new Error(`Bad box address: ${box.address}`);
    const sp = opts.statePaths ?? {};
    const stateDir = sp.stateDir ?? STATE_DIR;
    this.sshBin = opts.sshBin ?? 'ssh';
    const base = ctlBaseName(box);
    this.ctlPath = path.join(stateDir, 'ssh', `${base}.ctl`);
    this.logPath = path.join(stateDir, 'ssh', `${base}.log`);
    this.keyFile = sp.keyFile;
    this.knownHosts = sp.knownHosts ?? knownHostsPath();
    this.connectWaitMs = opts.connectWaitMs ?? 15_000;
    this.lookup = opts.lookup;
    this.maxOutputBytes = opts.maxOutputBytes ?? 64 * 1024 * 1024;
    if (Buffer.byteLength(this.ctlPath) > MAX_CTL_PATH) throw new Error(`Control socket path too long for ssh (${this.ctlPath}); move CODEWORKS_STATE_DIR somewhere shorter`);
  }

  /**
   * user@<the checked IP>. Before a connect has checked one: the address itself when it is an IP; for a host name, null
   * (nothing that would reach the box runs until connect() has looked it up and checked it).
   */
  get destination(): string | null {
    const ip = this.checkedIp ?? (net.isIP(this.box.address) ? this.box.address : null);
    return ip ? `${this.box.user}@${ip}` : null;
  }

  /**
   * The destination for -O check and -O exit, which only talk to the master behind the local control socket and never
   * to the box: the checked IP when there is one, otherwise the address as typed (ssh's syntax needs a destination).
   */
  private get controlDestination(): string { return this.destination ?? `${this.box.user}@${this.box.address}`; }

  /** Options every ssh call shares: no config file and no forwarding of any kind (NO_FORWARDING), then the control socket. */
  private baseArgs(): string[] {
    return [...NO_FORWARDING, '-S', this.ctlPath];
  }

  /** The held connection's command line (build contracts, step 2; since the one-way revision it forwards nothing). */
  masterArgs(): string[] {
    return [
      '-M', '-N', ...this.baseArgs(),
      '-o', 'BatchMode=yes',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3',
      '-o', 'ConnectTimeout=10',
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', `UserKnownHostsFile=${this.knownHosts}`,
      '-o', 'IdentitiesOnly=yes',
      // The host key is filed under the address as typed (with its port, as ssh writes it), not the IP connected to.
      '-o', `HostKeyAlias=${knownHostsName(this.box.address, this.box.sshPort)}`,
      '-o', 'CheckHostIP=no',
      '-i', this.keyFile ?? keyPath(),
      '-p', String(this.box.sshPort),
      '--', this.checkedDestination(),
    ];
  }

  /**
   * A command through the held connection. ControlMaster=no never starts a master; and should the control socket be gone,
   * ssh would quietly fall back to a fresh direct login, which ProxyCommand=false turns into an immediate failure (exit
   * 255), so commands only ever travel over a connection ensureConnected opened and checked.
   */
  private clientArgs(remote: string): string[] {
    return [...this.baseArgs(), '-o', 'ControlMaster=no', '-o', 'BatchMode=yes', '-o', 'ProxyCommand=false', '--', this.checkedDestination(), remote];
  }

  /** The destination for anything that reaches the box; a host name not yet looked up and checked by connect() throws. */
  private checkedDestination(): string {
    const d = this.destination;
    if (!d) {
      this.mark(false, 'not connected');
      throw new HostUnreachable(this.box.id, 'not connected');
    }
    return d;
  }

  status(): BoxStatus { return { ...this.state }; }

  private mark(connected: boolean, error: string | null): void {
    if (connected !== this.state.connected || this.state.since === null) this.state.since = Date.now();
    this.state.connected = connected;
    if (error !== null || connected) this.state.lastError = error;
  }

  /** Whether the held connection answers (`ssh -O check`). */
  async isConnected(): Promise<boolean> {
    if (!fs.existsSync(this.ctlPath)) return false;
    const r = await this.exec([...this.baseArgs(), '-O', 'check', '--', this.controlDestination], undefined, 10_000);
    return r.code === 0;
  }

  /** Start the held connection, or confirm the one already running. Throws BoxOffLimits or HostUnreachable. */
  ensureConnected(): Promise<void> {
    this.connecting ??= this.connect().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  /**
   * The box's address as IPs, each checked against that list: an IP as it is, a name looked up once. Throws
   * BoxOffLimits when the address or any answer is off limits, HostUnreachable when a name has no answer.
   */
  private async resolveChecked(): Promise<string> {
    const refuse = () => { this.mark(false, offLimitsMessage()); return new BoxOffLimits(); };
    const address = this.box.address;
    if (namesOffLimits(address)) throw refuse();
    if (net.isIP(address)) {
      if (isOffLimitsIp(address)) throw refuse();
      return address;
    }
    let ips: string[];
    try {
      ips = await (this.lookup ?? defaultLookup)(address);
    } catch (e) {
      const detail = `Could not resolve ${address} (${(e as Error)?.message ?? String(e)})`;
      this.mark(false, detail);
      throw new HostUnreachable(this.box.id, detail);
    }
    if (ips.some((ip) => !net.isIP(ip) || isOffLimitsIp(ip) || namesOffLimits(ip))) throw refuse();
    if (!ips.length) {
      const detail = `Could not resolve ${address}`;
      this.mark(false, detail);
      throw new HostUnreachable(this.box.id, detail);
    }
    return ips[0]!;
  }

  private async connect(): Promise<void> {
    // Checked and used together: ssh is given this IP, never the name, so it can't look the name up again itself. The
    // address checked last stays in use while the name is looked up again (the reconnect check runs every ~30 s, and
    // commands through the held connection go on meanwhile); the new answer replaces it once checked. An answer that is
    // off limits drops it, so nothing runs until a connect checks again; a failed lookup leaves it as it was.
    try {
      this.checkedIp = await this.resolveChecked();
    } catch (e) {
      if (e instanceof BoxOffLimits) this.checkedIp = null;
      // A name that can't be looked up just now (a DNS hiccup) doesn't make a box that is still answering unreachable:
      // with an address already checked, carry on with it (the held connection is checked below and marks it).
      if (!(e instanceof HostUnreachable) || this.checkedIp === null) throw e;
    }
    // The folder holds the control socket and ssh's log: 0700 even when it was already there with a looser mode
    // (mkdir's mode only applies to a folder it makes).
    const sshDir = path.dirname(this.ctlPath);
    fs.mkdirSync(sshDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(sshDir, 0o700);
    if (await this.isConnected()) { this.mark(true, null); return; }
    if (fs.existsSync(this.ctlPath)) {
      // The socket is there but -O check failed: ask whatever may still be behind it to end (a master that is stuck
      // rather than dead would otherwise go on holding a connection to the box), then clear the socket, which ssh would
      // refuse to replace.
      await this.exec([...this.baseArgs(), '-O', 'exit', '--', this.controlDestination], undefined, 10_000);
    }
    fs.rmSync(this.ctlPath, { force: true });
    if (!this.keyFile) await ensureKey();

    // ssh's messages go to a file, not a pipe: a pipe would break (and end the master) once this CodeWorks process exits.
    const log = fs.openSync(this.logPath, 'w', 0o600);
    const ended = { yes: false, code: null as number | null };
    let child: ChildProcess;
    try {
      child = this.spawnSsh(this.masterArgs(), { detached: true, stdio: ['ignore', 'ignore', log] });
    } finally {
      fs.closeSync(log);
    }
    child.on('error', () => { ended.yes = true; });
    child.on('exit', (code) => { ended.yes = true; ended.code = code; });
    child.unref();

    const deadline = Date.now() + this.connectWaitMs;
    for (;;) {
      if (await this.isConnected()) { this.mark(true, null); return; }
      if (ended.yes || Date.now() >= deadline) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    // Gave up: don't leave a half-started master trying in the background.
    if (!ended.yes && child.pid) { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ } }
    let why = '';
    try { why = lastLine(fs.readFileSync(this.logPath, 'utf8')); } catch { /* no log */ }
    const detail = why || (ended.yes ? `ssh exited (${ended.code ?? 'failed to start'})` : 'timed out connecting');
    this.mark(false, detail);
    throw new HostUnreachable(this.box.id, detail);
  }

  /**
   * Run one command on the box through the held connection and return its output. argv is quoted with shJoin into the
   * one remote command string ssh takes; free text (a prompt, a note) belongs in `input`, which goes on stdin.
   */
  async run(argv: string[], opts: { input?: string; timeoutMs?: number } = {}): Promise<string> {
    this.refuseOffLimits();
    const remote = shJoin(argv);
    if (!fs.existsSync(this.ctlPath)) {
      this.mark(false, 'not connected');
      throw new HostUnreachable(this.box.id, 'not connected');
    }
    const r = await this.exec(this.clientArgs(remote), opts.input, opts.timeoutMs ?? 15_000);
    if (r.timedOut) {
      this.mark(false, 'timed out');
      throw new HostUnreachable(this.box.id, 'timed out');
    }
    // The box answered in every case below, so the connection is up again even if an earlier command had marked it down.
    if (r.tooBig) {
      this.mark(true, null);
      throw new RemoteCommandError(this.box.id, 128 + (os.constants.signals.SIGKILL ?? 9), `${r.stderr}Output passed ${this.maxOutputBytes} bytes; the command was stopped.\n`, '');
    }
    if (r.code === null && r.signal) {
      this.mark(true, null);
      throw new RemoteCommandError(this.box.id, 128 + (os.constants.signals[r.signal] ?? 0), `${r.stderr}Stopped by ${r.signal}.\n`, r.stdout);
    }
    if (r.code === 255 || r.code === null) {
      const detail = lastLine(r.stderr) || 'ssh failed';
      this.mark(false, detail);
      throw new HostUnreachable(this.box.id, detail);
    }
    this.mark(true, null);
    if (r.code !== 0) throw new RemoteCommandError(this.box.id, r.code, r.stderr, r.stdout);
    return r.stdout;
  }

  /** A long-lived command on the box (the log copy), through the held connection; the caller reads and ends it. */
  spawn(argv: string[]): ChildProcess {
    this.refuseOffLimits();
    return this.spawnSsh(this.clientArgs(shJoin(argv)), { stdio: ['pipe', 'pipe', 'pipe'] });
  }

  /** The address as typed, or the IP last checked, names the off-limits server: nothing is run. */
  private refuseOffLimits(): void {
    if (namesOffLimits(this.box.address) || (this.checkedIp !== null && isOffLimitsIp(this.checkedIp))) throw new BoxOffLimits();
  }

  /** The only place this class starts ssh: every command line passes checkSshArgv first (it throws; nothing starts). */
  private spawnSsh(args: string[], o: SpawnOptions): ChildProcess {
    checkSshArgv(args);
    return spawnChild(this.sshBin, args, o);
  }

  /** End the held connection (`ssh -O exit`), for a box taken off the list or changed; waits for a connect under way. */
  async disconnect(): Promise<void> {
    // A connect still under way would otherwise bring the master up just after this ended nothing.
    if (this.connecting) await this.connecting.catch(() => undefined);
    if (fs.existsSync(this.ctlPath)) {
      await this.exec([...this.baseArgs(), '-O', 'exit', '--', this.controlDestination], undefined, 10_000);
    }
    this.mark(false, null);
  }

  private exec(args: string[], input: string | undefined, timeoutMs: number): Promise<ExecResult> {
    return new Promise((resolve) => {
      let child: ChildProcess;
      try {
        child = this.spawnSsh(args, { stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (e) {
        // A refused command line is a bug in CodeWorks, never "the box can't be reached": it rejects as itself.
        if (e instanceof ForwardingRefused) throw e;
        resolve({ code: null, signal: null, stdout: '', stderr: (e as Error).message, timedOut: false, tooBig: false });
        return;
      }
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      let size = 0;
      let timedOut = false;
      let tooBig = false;
      let settled = false;
      const finish = (code: number | null, signal: NodeJS.Signals | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ code, signal, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), timedOut, tooBig });
      };
      const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
      child.stdout?.on('data', (b: Buffer) => {
        if (tooBig) return;
        size += b.length;
        if (size <= this.maxOutputBytes) out.push(b); else { tooBig = true; child.kill('SIGKILL'); }
      });
      child.stderr?.on('data', (b: Buffer) => { err.push(b); });
      // A missing ssh program shows up as 'error' (there may be no 'close' after it); no signal, so it reads as unreachable.
      child.on('error', (e) => { err.push(Buffer.from(e.message)); finish(null, null); });
      child.on('close', (code, signal) => finish(code, signal));
      // ssh reads stdin for the remote command; with no input it must see the end at once, or a command reading stdin waits.
      child.stdin?.on('error', () => { /* the command ended before reading it all */ });
      child.stdin?.end(input ?? '');
    });
  }
}

async function defaultLookup(host: string): Promise<string[]> {
  return (await dns.lookup(host, { all: true })).map((r) => r.address);
}
