import path from 'node:path';
import net from 'node:net';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { profile } from '../../profile/index.js';

/**
 * Android tools: the one way CodeWorks talks to adb. Every call is execFile/spawn with an argument
 * array (no shell). The adb server (127.0.0.1:5037, user owner) is shared with the project sessions that build and
 * debug apps, so the commands that would cut them off (kill-server, reconnect, usb, tcpip, root...) are refused here,
 * whoever asks. Nothing in here is specific to one app or one phone.
 */

export const ANDROID_HOME = path.join(profile().androidHome, 'sdk');
export function adbPath(): string { return process.env.CODEWORKS_ADB || `${ANDROID_HOME}/platform-tools/adb`; }
/** The adb server's port (tests point it at a fake server). */
export function adbPort(): number {
  const p = Number(process.env.CODEWORKS_ADB_PORT);
  return Number.isInteger(p) && p > 0 && p < 65536 ? p : 5037;
}
function adbEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ANDROID_HOME };
  if (process.env.CODEWORKS_ADB_PORT) env.ANDROID_ADB_SERVER_PORT = String(adbPort());
  return env;
}

export const SERIAL_RE = /^[\w.:@%-]{1,128}$/;
export const PACKAGE_RE = /^[A-Za-z]\w*(\.[A-Za-z_]\w*)+$/;
export const PAIR_CODE_RE = /^\d{6}$/;

/** Commands that disturb the shared server or reboot/reconfigure the phone: never run, whatever asks. */
const REFUSED = new Set(['kill-server', 'reconnect', 'usb', 'tcpip', 'root', 'unroot', 'remount', 'disable-verity', 'enable-verity', 'sideload']);

/** Why these arguments may not run, or null when they may. Only `-s SERIAL` may come before the command. */
export function refusedArgs(args: string[]): string | null {
  let i = 0;
  if (args[0] === '-s') { if (!SERIAL_RE.test(args[1] ?? '')) return 'bad serial'; i = 2; }
  const cmd = args[i];
  if (!cmd || cmd.startsWith('-')) return 'no command';
  const rest = args.slice(i + 1);
  if (REFUSED.has(cmd) || /^reboot/.test(cmd)) return `adb ${cmd} is never run by CodeWorks (it would disturb the shared adb server or the phone)`;
  if (cmd === 'start-server' && rest.includes('--one-device')) return 'adb start-server --one-device is never run by CodeWorks';
  // A bare `adb disconnect` drops every wireless device, including other sessions' ones.
  if (cmd === 'disconnect' && (rest.length !== 1 || !SERIAL_RE.test(rest[0]))) return 'adb disconnect needs exactly one device';
  if (cmd === 'shell' && /^reboot\b/.test(rest[0] ?? '')) return 'rebooting the phone is never done by CodeWorks';
  return null;
}

export class AdbRefused extends Error { statusCode = 400; }

export interface AdbResult { code: number | null; stdout: string; stderr: string; timedOut: boolean }
export interface AdbBufferResult { code: number | null; stdout: Buffer; stderr: string; timedOut: boolean; tooBig: boolean }

/** Run adb with these arguments; never throws for a non-zero exit (the caller reads code/stdout). */
export function adb(args: string[], o: { timeoutMs?: number; maxBuffer?: number } = {}): Promise<AdbResult> {
  const why = refusedArgs(args);
  if (why) return Promise.reject(new AdbRefused(why));
  return new Promise((resolve) => {
    execFile(adbPath(), args, { env: adbEnv(), timeout: o.timeoutMs ?? 10_000, maxBuffer: o.maxBuffer ?? 4 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean }) | null;
      const code = !e ? 0 : typeof e.code === 'number' ? e.code : null;
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') || (e && typeof e.code === 'string' ? e.message : ''), timedOut: !!e?.killed });
    });
  });
}

/** Binary output (screencap), capped: more than maxBytes kills the child and reports tooBig. */
export function adbBuffer(args: string[], o: { timeoutMs: number; maxBytes: number }): Promise<AdbBufferResult> {
  const why = refusedArgs(args);
  if (why) return Promise.reject(new AdbRefused(why));
  return new Promise((resolve) => {
    let child: ChildProcess;
    try { child = spawn(adbPath(), args, { env: adbEnv(), stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { resolve({ code: null, stdout: Buffer.alloc(0), stderr: (e as Error).message, timedOut: false, tooBig: false }); return; }
    const chunks: Buffer[] = [];
    let size = 0, stderr = '', timedOut = false, tooBig = false, done = false;
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(chunks), stderr: stderr.slice(0, 4000), timedOut, tooBig });
    };
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, o.timeoutMs);
    child.stdout!.on('data', (b: Buffer) => {
      size += b.length;
      if (size > o.maxBytes) { tooBig = true; child.kill('SIGKILL'); return; }
      chunks.push(b);
    });
    child.stderr!.on('data', (b: Buffer) => { if (stderr.length < 4000) stderr += b.toString('utf8'); });
    child.on('error', (e) => { stderr += e.message; finish(null); });
    child.on('close', (code) => finish(code));
  });
}

/** A long-running adb child (logcat, screenrecord), refused like any other call. */
export function adbSpawn(args: string[]): ChildProcess {
  const why = refusedArgs(args);
  if (why) throw new AdbRefused(why);
  return spawn(adbPath(), args, { env: adbEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
}

/* ---------------- the adb server protocol (device list without spawning anything) ---------------- */

export interface Device {
  serial: string;
  state: string;
  model?: string;
  product?: string;
  device?: string;
  transportId?: string;
  wireless: boolean;
}

export const isWireless = (serial: string) => serial.includes(':') || serial.includes('._adb-tls-connect._tcp');

/** `host:devices-l` output → devices. A line is the serial, its state (which may be several words), then key:value pairs. */
export function parseDevicesL(text: string): Device[] {
  const out: Device[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('List of devices') || line.startsWith('*')) continue;
    const parts = line.split(/\s+/);
    const serial = parts[0];
    if (!SERIAL_RE.test(serial) || parts.length < 2) continue;
    const state: string[] = [];
    const kv: Record<string, string> = {};
    for (const p of parts.slice(1)) {
      const m = /^(usb|product|model|device|transport_id|features):(.*)$/.exec(p);
      if (m) kv[m[1]] = m[2];
      else if (!Object.keys(kv).length) state.push(p);
    }
    const clean = (v: string | undefined) => (v ? v.replace(/[^\w.@+-]/g, '').slice(0, 80) || undefined : undefined);
    const d: Device = { serial, state: state.join(' ').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120) || 'unknown', wireless: isWireless(serial) };
    if (clean(kv.model)) d.model = clean(kv.model);
    if (clean(kv.product)) d.product = clean(kv.product);
    if (clean(kv.device)) d.device = clean(kv.device);
    if (/^\d{1,10}$/.test(kv.transport_id ?? '')) d.transportId = kv.transport_id;
    out.push(d);
  }
  return out;
}

/**
 * Ask the adb server for its devices over its own socket protocol: request = 4 hex digits of length + payload; reply =
 * OKAY + 4 hex digits of length + data. Nothing listening (no server running): an empty list; the server is never
 * started just to look.
 */
export function hostDevices(port = adbPort(), timeoutMs = 2000): Promise<Device[]> {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: '127.0.0.1', port });
    let buf = Buffer.alloc(0);
    let done = false;
    const finish = (err: Error | null, list?: Device[]) => {
      if (done) return;
      done = true;
      sock.destroy();
      if (err) reject(err); else resolve(list ?? []);
    };
    sock.setTimeout(timeoutMs, () => finish(new Error('adb server did not answer')));
    sock.on('connect', () => {
      const req = 'host:devices-l';
      sock.write(req.length.toString(16).padStart(4, '0') + req);
    });
    sock.on('data', (b: Buffer) => {
      buf = Buffer.concat([buf, b]);
      if (buf.length > 1024 * 1024) return finish(new Error('adb server reply too large'));
      if (buf.length < 4) return;
      const status = buf.subarray(0, 4).toString('latin1');
      if (status === 'FAIL') {
        if (buf.length < 8) return;
        const n = parseInt(buf.subarray(4, 8).toString('latin1'), 16);
        if (buf.length >= 8 + n || Number.isNaN(n)) finish(new Error(`adb server: ${buf.subarray(8, 8 + (n || 0)).toString('utf8')}`));
        return;
      }
      if (status !== 'OKAY') return finish(new Error('adb server: unexpected reply'));
      if (buf.length < 8) return;
      const n = parseInt(buf.subarray(4, 8).toString('latin1'), 16);
      if (Number.isNaN(n)) return finish(new Error('adb server: bad length'));
      if (buf.length >= 8 + n) finish(null, parseDevicesL(buf.subarray(8, 8 + n).toString('utf8')));
    });
    sock.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ECONNREFUSED') finish(null, []);
      else finish(e);
    });
    sock.on('close', () => finish(new Error('adb server closed the connection')));
  });
}

/** `getprop` output ("[key]: [value]" per line) → a map. */
export function parseGetprop(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of text.matchAll(/^\[([\w.-]+)\]: \[(.*)\]\s*$/gm)) out[m[1]] = m[2];
  return out;
}

/* ---------------- what the owner types: addresses and codes ---------------- */

/** IPv4 in the private ranges only (10/8, 172.16/12, 192.168/16). */
export function privateIPv4(host: unknown): host is string {
  if (typeof host !== 'string') return false;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const o = m.slice(1).map(Number);
  if (o.some((x, i) => x > 255 || String(x) !== m[i + 1])) return false;
  return o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168);
}
export function validPort(p: unknown): p is number {
  const n = typeof p === 'string' && /^\d{1,5}$/.test(p) ? Number(p) : p;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 65535;
}

/** Text from the phone (device names, log lines) on one line, without control characters: pick.ts's flattening. */
export { flat as flatText } from '../pick.js';
