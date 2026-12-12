import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { SAFE_PATH } from '../../lib/commandRunner.js';
import { LINE_MAX, knowsAllowedMail, knowsMetrics } from './rules.js';

/**
 * How Share runs cloudflared: a protected quick tunnel, `cloudflared tunnel --url http://127.0.0.1:<forwarder's port>
 * --allowed-mail=<address>`, which needs no Cloudflare account or key on this server. Its rules:
 * - Only a cloudflared in the system folders (/usr/bin, /usr/local/bin), a regular file owned by root that only root can change.
 * - Always inside bubblewrap (no bubblewrap, no link): its own process, user and mount namespaces, the network shared (it has to
 *   reach Cloudflare and 127.0.0.1:<port>), /usr read-only with /usr/local/etc hidden, from /etc only what name lookups and
 *   certificates need (never /etc/cloudflared, where a rented server's own tunnel key lives), a memory folder as HOME, an empty
 *   environment but PATH, HOME and a locale. So it sees none of CodeWorks' data, no project and no key.
 * - It never reaches the dev server itself: its --url is Share's forwarder (forwarder.ts) on another loopback port.
 * - Three ways it ends even if something goes wrong: CodeWorks' own timer (the person's pick); `timeout` inside the sandbox, three
 *   minutes after that; and bubblewrap's --die-with-parent with its own process namespace, so CodeWorks stopping or crashing ends
 *   it at once. It runs in a process group of its own, which a stop kills whole.
 */

export const BWRAP_PATHS = ['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap'];
export const CLOUDFLARED_PATHS = ['/usr/bin/cloudflared', '/usr/local/bin/cloudflared'];
const KILL_GRACE_MS = 3_000;

let binOverride: string | null = null;
/** Tests only: use this cloudflared (a stand-in script), skipping the owned-by-root check; null puts the real search back. */
export function setCloudflaredForTests(p: string | null): void {
  if (!process.env.VITEST) throw new Error('setCloudflaredForTests is for tests only');
  binOverride = p;
}

const executable = (p: string): boolean => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } };
export const findBwrap = (): string | null => BWRAP_PATHS.find(executable) ?? null;

/** This server's cloudflared, or null: a root-owned regular file in a system folder, writable by no one else. */
export function findCloudflared(): string | null {
  if (binOverride) return executable(binOverride) ? binOverride : null;
  for (const p of CLOUDFLARED_PATHS) {
    try {
      const st = fs.statSync(p);
      if (st.isFile() && st.uid === 0 && (st.mode & 0o022) === 0 && executable(p)) return p;
    } catch { /* not there */ }
  }
  return null;
}

const realOr = (p: string): string => { try { return fs.realpathSync(p); } catch { return p; } };

/** The bubblewrap arguments around one cloudflared command line (`argv`, the program first). `net`: share the network. */
export function sandboxArgs(bin: string, argv: string[], net: boolean): string[] {
  const args = [
    '--unshare-all', ...(net ? ['--share-net'] : []), '--die-with-parent', '--new-session',
    '--ro-bind', '/usr', '/usr', '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/sbin', '/sbin', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
    // Hidden: a cloudflared settings folder there (a config or key) would change what the quick tunnel does.
    ...(fs.existsSync('/usr/local/etc') ? ['--tmpfs', '/usr/local/etc'] : []),
    '--ro-bind-try', '/etc/ssl', '/etc/ssl', '--ro-bind-try', '/etc/ca-certificates', '/etc/ca-certificates',
    '--ro-bind-try', realOr('/etc/resolv.conf'), '/etc/resolv.conf', '--ro-bind-try', '/etc/hosts', '/etc/hosts',
    '--ro-bind-try', '/etc/nsswitch.conf', '/etc/nsswitch.conf', '--ro-bind-try', '/etc/gai.conf', '/etc/gai.conf',
    '--ro-bind-try', '/etc/localtime', '/etc/localtime', '--ro-bind-try', '/etc/ld.so.cache', '/etc/ld.so.cache',
    '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--tmpfs', '/home/share',
  ];
  // A cloudflared outside /usr (only a test's stand-in) is shown at its own path, read-only.
  if (!bin.startsWith('/usr/')) args.push('--ro-bind', bin, bin);
  args.push('--chdir', '/home/share', '--clearenv', '--setenv', 'PATH', SAFE_PATH, '--setenv', 'HOME', '/home/share', '--setenv', 'TMPDIR', '/tmp', '--setenv', 'LANG', 'C.UTF-8');
  return [...args, '--', ...argv];
}

/**
 * The command line of one link: cloudflared under `timeout`, which ends it three minutes after CodeWorks' own timer would.
 * `forwardPort` is Share's forwarder (forwarder.ts), never the dev server itself. `metrics`: this cloudflared takes --metrics,
 * so its metrics page goes on a loopback port the system picks instead of its usual fixed ones.
 */
export function tunnelArgv(bin: string, forwardPort: number, email: string, minutes: number, metrics = false): string[] {
  return ['/usr/bin/timeout', '-k', '10', `${Math.ceil(minutes * 60) + 180}`, bin, 'tunnel', '--no-autoupdate', ...(metrics ? ['--metrics', '127.0.0.1:0'] : []), '--url', `http://127.0.0.1:${forwardPort}`, `--allowed-mail=${email}`];
}

/** `failed`: the help run didn't end cleanly (a timeout, an error, a non-zero exit), so what the program knows is not known. */
export interface CloudflaredHelp { allowedMail: boolean; metrics: boolean; failed?: true }
const helpCache = new Map<string, CloudflaredHelp>();
/**
 * What this cloudflared knows, from its own `tunnel --help`, run in the sandbox with no network (10 s at most), cached per
 * file. Only a run that ended by itself, with exit 0 or with help that names --allowed-mail, is cached; any other end answers
 * `failed` and the next call asks again.
 */
export async function cloudflaredHelp(bin: string): Promise<CloudflaredHelp> {
  const none = { allowedMail: false, metrics: false };
  const bw = findBwrap();
  if (!bw) return none;
  let key: string;
  try { const st = fs.statSync(bin); key = `${bin}:${st.size}:${st.mtimeMs}`; } catch { return none; }
  const known = helpCache.get(key);
  if (known) return known;
  const run = await new Promise<{ text: string; clean: boolean }>((resolve) => {
    let text = '';
    let timedOut = false;
    let child: ChildProcess;
    try { child = spawn(bw, sandboxArgs(bin, [bin, 'tunnel', '--help'], false), { cwd: '/', env: { PATH: SAFE_PATH }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch { resolve({ text: '', clean: false }); return; }
    const take = (b: Buffer) => { if (text.length < 256 * 1024) text += b.toString('utf8'); };
    child.stdout?.on('data', take);
    child.stderr?.on('data', take);
    const timer = setTimeout(() => { timedOut = true; killGroup(child.pid, 'SIGKILL'); }, 10_000);
    child.on('error', () => { clearTimeout(timer); resolve({ text: '', clean: false }); });
    // Ended by itself: exit 0, or a non-zero exit whose help still names --allowed-mail (some builds may end their help that
    // way; what it printed is the program's own answer). A run cut short, or a non-zero one without it, is never taken as an answer.
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ text, clean: !timedOut && !signal && code !== null && (code === 0 || knowsAllowedMail(text)) }); });
  });
  if (!run.clean) return { ...none, failed: true };
  const r = { allowedMail: knowsAllowedMail(run.text), metrics: knowsMetrics(run.text) };
  helpCache.set(key, r);
  return r;
}

/** Does this cloudflared know --allowed-mail? */
export const supportsAllowedMail = async (bin: string): Promise<boolean> => (await cloudflaredHelp(bin)).allowedMail;

export function killGroup(pid: number | undefined, sig: NodeJS.Signals): void {
  if (!pid) return;
  try { process.kill(-pid, sig); } catch { try { process.kill(pid, sig); } catch { /* gone */ } }
}

/** `forwardPort`: the forwarder's port, where cloudflared sends the visitors. */
export interface TunnelSpec { bin: string; forwardPort: number; email: string; minutes: number; metrics?: boolean }
export interface Tunnel { pid: number | undefined; stop(): Promise<void> }

/**
 * Starts one link's cloudflared. `onLine` gets each line of its output (cut to LINE_MAX), `onExit` its end (once). Throws when
 * bubblewrap is missing: no sandbox, no link.
 */
export function startTunnel(spec: TunnelSpec, onLine: (line: string) => void, onExit: (code: number | null) => void): Tunnel {
  const bw = findBwrap();
  if (!bw) throw new Error('bubblewrap is not installed, so no link is made.');
  const child = spawn(bw, sandboxArgs(spec.bin, tunnelArgv(spec.bin, spec.forwardPort, spec.email, spec.minutes, spec.metrics), true), { cwd: '/', env: { PATH: SAFE_PATH }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let rest = '';
  const take = (b: Buffer) => {
    rest += b.toString('utf8');
    const lines = rest.split('\n');
    rest = (lines.pop() ?? '').slice(-8192);
    for (const l of lines) { try { onLine(l.slice(0, LINE_MAX)); } catch { /* a listener never breaks the tunnel */ } }
  };
  child.stdout?.on('data', take);
  child.stderr?.on('data', take);
  let exited = false;
  const done = new Promise<void>((resolve) => {
    const fin = (code: number | null) => { if (exited) return; exited = true; killGroup(child.pid, 'SIGKILL'); resolve(); try { onExit(code); } catch { /* ignore */ } };
    child.on('error', () => fin(null));
    child.on('exit', (code) => fin(code));
  });
  return {
    pid: child.pid,
    async stop() {
      if (exited) return;
      killGroup(child.pid, 'SIGTERM');
      const t = setTimeout(() => killGroup(child.pid, 'SIGKILL'), KILL_GRACE_MS);
      await done;
      clearTimeout(t);
    },
  };
}
