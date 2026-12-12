import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { adb, adbPort, ANDROID_HOME, type Device } from './adb.js';
import { owner } from '../../lib/owner.js';
import { profile } from '../../profile/index.js';

/**
 * Android tools round 2: the SDK emulator, for UI checks when the phone isn't handy. CodeWorks
 * lists the AVDs, starts one headless (detached, so a CodeWorks restart leaves it running: KillMode=process) and stops
 * it on request with `adb -s emulator-P emu kill`. It never stops an emulator on its own. Generic: any AVD in the AVD
 * home. Tests point the SDK, the AVD home and the KVM device elsewhere (CODEWORKS_ANDROID_SDK, CODEWORKS_AVD_HOME,
 * CODEWORKS_KVM_DEVICE).
 */

export function sdkRoot(): string { return process.env.CODEWORKS_ANDROID_SDK || ANDROID_HOME; }
export function avdHome(): string { return process.env.CODEWORKS_AVD_HOME || path.join(profile().androidHome, 'avd'); }
export function emulatorPath(): string { return path.join(sdkRoot(), 'emulator', 'emulator'); }
function kvmDevice(): string { return process.env.CODEWORKS_KVM_DEVICE || '/dev/kvm'; }

/** AVD names as avdmanager allows them (letters, digits, dot, underscore, dash), no leading dot or dash. */
export const AVD_RE = /^[A-Za-z0-9][\w.-]{0,63}$/;
/** CodeWorks starts emulators from this console port up (even ports; adb uses port + 1), clear of the default 5554. */
export const FIRST_PORT = 5584;
const LAST_PORT = 5682;
export const kvmMessage = () => `CodeWorks can't use KVM yet (it needs a restart after ${owner()} was added to the kvm group)`;

export interface Avd { name: string; target: string | null; running: string | null }

const bad = (msg: string, statusCode: number) => Object.assign(new Error(msg), { statusCode });

/** `key=value` lines of an AVD's .ini. */
export function parseIni(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = /^\s*([\w.-]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** The AVDs in the AVD home: <name>.ini plain files (links ignored), with their target (e.g. android-35). */
export function scanAvds(home = avdHome()): Array<{ name: string; target: string | null }> {
  let names: string[];
  try { names = fs.readdirSync(home); } catch { return []; }
  const out: Array<{ name: string; target: string | null }> = [];
  for (const f of names) {
    if (!f.endsWith('.ini')) continue;
    const name = f.slice(0, -4);
    if (!AVD_RE.test(name)) continue;
    const p = path.join(home, f);
    let text: string;
    try {
      const st = fs.lstatSync(p);
      if (!st.isFile() || st.size > 64 * 1024) continue;
      text = fs.readFileSync(p, 'utf8');
    } catch { continue; }
    const t = parseIni(text).target;
    out.push({ name, target: t && /^[\w.:-]{1,64}$/.test(t) ? t : null });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** An emulator command line → its AVD and console port (null when it has no -port). */
export function parseEmulatorArgs(argv: string[]): { avd: string; port: number | null } | null {
  let avd: string | null = null;
  let port: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if ((a === '-avd' || a === '--avd') && argv[i + 1]) avd = argv[++i];
    else if (a.startsWith('@') && a.length > 1 && !avd) avd = a.slice(1);
    else if ((a === '-port' || a === '--port') && /^\d{1,5}$/.test(argv[i + 1] ?? '')) port = Number(argv[++i]);
    else if ((a === '-ports' || a === '--ports') && /^\d{1,5},\d{1,5}$/.test(argv[i + 1] ?? '')) port = Number(argv[++i].split(',')[0]);
  }
  return avd && AVD_RE.test(avd) ? { avd, port } : null;
}

export interface EmulatorProc { pid: number; avd: string; port: number | null }

/**
 * The emulator processes of this SDK, from /proc: a command line whose program (or script, for a wrapper) lives in
 * <sdk>/emulator/ (the launcher and its qemu-system child both qualify; same AVD, same port).
 */
export function scanProcesses(sdk = sdkRoot(), proc = '/proc'): EmulatorProc[] {
  const dir = path.join(sdk, 'emulator') + path.sep;
  let pids: string[];
  try { pids = fs.readdirSync(proc).filter((p) => /^\d+$/.test(p)); } catch { return []; }
  const out: EmulatorProc[] = [];
  for (const pid of pids) {
    let argv: string[];
    try { argv = fs.readFileSync(path.join(proc, pid, 'cmdline'), 'utf8').split('\0').filter(Boolean); } catch { continue; }
    if (!argv.slice(0, 2).some((a) => a.startsWith(dir))) continue;
    const e = parseEmulatorArgs(argv);
    if (e) out.push({ pid: Number(pid), ...e });
  }
  return out;
}

/** Is this local TCP port free to listen on? */
function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen({ port, host: '127.0.0.1', exclusive: true }, () => s.close(() => resolve(true)));
  });
}

export interface EmulatorOpts {
  /** The devices adb lists now (the shared device poller). */
  devices: () => Device[] | Promise<Device[]>;
  /** How long start() watches for an emulator that dies at once (ms). */
  earlyExitMs?: number;
}

/** The AVDs and their running emulators; start and stop on request. */
export class Emulators {
  /** AVD → port of starts in flight (the process may not show in /proc yet). */
  private starting = new Map<string, { port: number; pid: number; at: number }>();
  /** emulator serial → AVD name, from `adb emu avd name` (emulators started elsewhere without -port). */
  private names = new Map<string, string>();
  private lock: Promise<unknown> = Promise.resolve();

  constructor(private opts: EmulatorOpts) {}

  private alive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } }

  /** AVD name → { serial, pids } for every running emulator of this SDK. */
  private async running(): Promise<Map<string, { serial: string; pids: number[] }>> {
    const map = new Map<string, { serial: string; pids: number[] }>();
    const procs = scanProcesses();
    for (const p of procs) {
      const cur = map.get(p.avd);
      if (cur) { cur.pids.push(p.pid); continue; }
      map.set(p.avd, { serial: p.port ? `emulator-${p.port}` : '', pids: [p.pid] });
    }
    for (const [avd, s] of this.starting) {
      if (Date.now() - s.at > 60_000 || !this.alive(s.pid)) { this.starting.delete(avd); continue; }
      if (!map.has(avd)) map.set(avd, { serial: `emulator-${s.port}`, pids: [s.pid] });
    }
    // Emulators without -port on their command line: ask each unknown emulator-P serial which AVD it runs.
    const devices = await Promise.resolve(this.opts.devices()).catch(() => [] as Device[]);
    const serials = devices.map((d) => d.serial).filter((s) => /^emulator-\d{4,5}$/.test(s));
    for (const k of this.names.keys()) if (!serials.includes(k)) this.names.delete(k);
    const known = new Set([...map.values()].map((v) => v.serial));
    const unnamed = [...map.entries()].filter(([, v]) => !v.serial);
    if (unnamed.length) {
      for (const serial of serials.filter((s) => !known.has(s))) {
        let name = this.names.get(serial);
        if (!name) {
          const r = await adb(['-s', serial, 'emu', 'avd', 'name'], { timeoutMs: 3000 }).catch(() => null);
          const first = r && r.code === 0 ? r.stdout.split('\n')[0].trim() : '';
          if (!AVD_RE.test(first)) continue;
          name = first;
          this.names.set(serial, name);
        }
        const v = map.get(name);
        if (v && !v.serial) v.serial = serial;
      }
    }
    return map;
  }

  async list(): Promise<Avd[]> {
    const run = await this.running();
    return scanAvds().map((a) => ({ ...a, running: run.get(a.name)?.serial || null }));
  }

  private find(name: unknown): { name: string; target: string | null } {
    if (typeof name !== 'string' || !AVD_RE.test(name)) throw bad('Bad emulator name', 400);
    const avd = scanAvds().find((a) => a.name === name);
    if (!avd) throw bad(`There is no emulator called ${name}.`, 404);
    return avd;
  }

  /** The first free even console port from 5584 (its adb port, +1, free too; not used by a running emulator). */
  private async freePort(taken: Set<number>, devices: Device[]): Promise<number> {
    for (const d of devices) { const m = /^emulator-(\d+)$/.exec(d.serial); if (m) taken.add(Number(m[1])); }
    for (let p = FIRST_PORT; p <= LAST_PORT; p += 2) {
      if (taken.has(p)) continue;
      if (await portFree(p) && await portFree(p + 1)) return p;
    }
    throw bad('No free emulator port (5584-5682).', 503);
  }

  /** One start at a time, so two starts never pick the same port or the same AVD. */
  start(name: unknown): Promise<{ serial: string; log: string }> {
    const next = this.lock.then(() => this.startNow(name));
    this.lock = next.catch(() => undefined);
    return next;
  }

  private async startNow(name: unknown): Promise<{ serial: string; log: string }> {
    const avd = this.find(name);
    const run = await this.running();
    if (run.has(avd.name)) throw bad(`${avd.name} is already running${run.get(avd.name)!.serial ? ` (${run.get(avd.name)!.serial})` : ''}.`, 409);
    try { fs.closeSync(fs.openSync(kvmDevice(), fs.constants.O_RDWR)); } catch { throw bad(kvmMessage(), 409); }
    const bin = emulatorPath();
    try { fs.accessSync(bin, fs.constants.X_OK); } catch { throw bad(`The Android emulator is not installed (${bin}).`, 503); }

    const taken = new Set<number>();
    for (const v of run.values()) { const m = /^emulator-(\d+)$/.exec(v.serial); if (m) taken.add(Number(m[1])); }
    const devices = await Promise.resolve(this.opts.devices()).catch(() => [] as Device[]);
    const port = await this.freePort(taken, devices);

    const log = path.join(avdHome(), `${avd.name}.log`);
    let fd: number;
    try { fd = fs.openSync(log, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, 0o644); }
    catch (e) { throw bad(`Could not open the emulator log ${log}: ${(e as Error).message}`, 500); }
    const env: NodeJS.ProcessEnv = { ...process.env, ANDROID_HOME: sdkRoot(), ANDROID_SDK_ROOT: sdkRoot(), ANDROID_AVD_HOME: avdHome() };
    if (process.env.CODEWORKS_ADB_PORT) env.ANDROID_ADB_SERVER_PORT = String(adbPort());
    const args = ['-avd', avd.name, '-no-window', '-no-audio', '-no-boot-anim', '-gpu', 'swiftshader_indirect', '-port', String(port), '-no-snapshot-save'];
    const child = spawn(bin, args, { detached: true, stdio: ['ignore', fd, fd], env, cwd: avdHome() });
    fs.closeSync(fd);
    const early = new Promise<string | null>((resolve) => {
      const t = setTimeout(() => resolve(null), this.opts.earlyExitMs ?? 1000);
      child.once('error', (e) => { clearTimeout(t); resolve(e.message); });
      child.once('exit', (code, sig) => { clearTimeout(t); resolve(`it stopped at once (${sig ?? `exit ${code}`})`); });
    });
    if (child.pid) this.starting.set(avd.name, { port, pid: child.pid, at: Date.now() });
    const failed = await early;
    child.unref();
    if (failed) {
      this.starting.delete(avd.name);
      let tail = '';
      try { tail = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).slice(-5).join(' | ').slice(0, 600); } catch { /* no log */ }
      throw bad(`The emulator did not start: ${failed}.${tail ? ` Log: ${tail}` : ''}`, 502);
    }
    return { serial: `emulator-${port}`, log };
  }

  async stop(name: unknown): Promise<{ ok: boolean; serial: string; output: string }> {
    const avd = this.find(name);
    const run = await this.running();
    const r = run.get(avd.name);
    if (!r) throw bad(`${avd.name} is not running.`, 409);
    if (!r.serial) throw bad(`${avd.name} is running, but CodeWorks can't tell its adb serial yet. Try again in a moment.`, 409);
    const res = await adb(['-s', r.serial, 'emu', 'kill'], { timeoutMs: 15_000 }).catch((e: Error) => ({ code: null, stdout: '', stderr: e.message, timedOut: false }));
    let output = (res.stdout + res.stderr).trim().slice(0, 500);
    let ok = res.code === 0;
    if (!ok && r.pids.length) {
      // Still booting (its console may not answer yet): end exactly the processes found for this AVD.
      for (const pid of r.pids) { try { process.kill(pid, 'SIGTERM'); ok = true; } catch { /* gone */ } }
      if (ok) output = `${output ? `${output} ` : ''}(ended the emulator process instead)`.trim();
    }
    this.starting.delete(avd.name);
    return { ok, serial: r.serial, output };
  }
}
