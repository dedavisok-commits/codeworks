import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { adb, adbBuffer, adbSpawn } from './adb.js';
import { uniqueDest } from '../../routes/v2.js';

/**
 * The phone's screen: a screenshot (screencap) or a recording (screenrecord, 3 minutes at most), saved in the session's
 * project uploads as android-<time>.png / .mp4 so the window can show it and Claude can read it.
 */

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const MAX_SHOT = 20 * 1024 * 1024;
const MAX_VIDEO = 500 * 1024 * 1024;
const stamp = () => new Date().toISOString().replace(/\.\d+Z$/, '').replace(/[:T]/g, '-');
const bad = (msg: string, statusCode: number) => Object.assign(new Error(msg), { statusCode });
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref());

export interface SavedMedia { path: string; name: string; bytes: number }

export async function screenshot(serial: string, dir: string): Promise<SavedMedia> {
  const r = await adbBuffer(['-s', serial, 'exec-out', 'screencap', '-p'], { timeoutMs: 20_000, maxBytes: MAX_SHOT });
  if (r.tooBig) throw bad('The screenshot was larger than 20 MB.', 502);
  if (r.timedOut) throw bad('The phone did not send a screenshot within 20 s.', 504);
  if (r.code !== 0 || !r.stdout.subarray(0, 8).equals(PNG_MAGIC)) throw bad(`The phone did not send a screenshot${r.stderr.trim() ? `: ${r.stderr.trim().slice(0, 200)}` : '.'}`, 502);
  const dest = uniqueDest(dir, `android-${stamp()}.png`);
  fs.writeFileSync(dest, r.stdout, { flag: 'wx', mode: 0o644 });
  return { path: dest, name: path.basename(dest), bytes: r.stdout.length };
}

interface Recording { id: string; serial: string; dir: string; child: ChildProcess; startedAt: number; running: boolean; exited: Promise<void>; stopping?: Promise<SavedMedia> }

const REC_LIMIT_S = 180;
const remoteOf = (id: string) => `/sdcard/cw-rec-${id}.mp4`;
/**
 * A `pkill -f` pattern for the screenrecord process writing one recording (id: 12 hex characters) or any CodeWorks
 * recording (no id). Anchored on the command name, so it never matches the device shell that runs a command line
 * holding the same path (the one pkill runs in, or the one around screenrecord), and never another tool's
 * screenrecord, whose file is not /sdcard/cw-rec-*. The single quotes keep the device shell from globbing it.
 */
export const recPattern = (id?: string) => `'^[^ ]*screenrecord .*/cw-rec-${id ?? '[0-9a-f]*'}\\.mp4'`;

/** One recording per phone. The child is `adb shell screenrecord`; it ends by itself at 3 minutes. */
export class Recorder {
  private recs = new Map<string, Recording>();
  /** Per phone, once per process: leftovers from a CodeWorks that died mid-recording, cleared before the first start. */
  private swept = new Map<string, Promise<void>>();

  /** mine: whether the recording was started for this uploads folder (when one is given). */
  status(serial: string, dir?: string): { recording: boolean; startedAt: number | null; mine?: boolean } {
    const r = this.recs.get(serial);
    return { recording: !!r?.running, startedAt: r ? r.startedAt : null, ...(dir !== undefined && r ? { mine: r.dir === dir } : {}) };
  }

  async start(serial: string, dir: string): Promise<{ startedAt: number }> {
    // A recording another project started has ended by itself (3:00) and nobody there pressed Stop (its windows may all
    // be gone, and Stop from here is refused): save it into that project's uploads, so this phone is not blocked.
    const old = this.recs.get(serial);
    if (old && !old.running && !old.stopping && old.dir !== dir) await this.stop(serial, old.dir).catch(() => null);
    this.refuseBusy(serial);
    let sweep = this.swept.get(serial);
    if (!sweep) { sweep = this.sweep(serial); this.swept.set(serial, sweep); }
    await sweep;
    this.refuseBusy(serial); // another start may have won while the sweep ran
    const id = crypto.randomBytes(6).toString('hex');
    const child = adbSpawn(['-s', serial, 'shell', 'screenrecord', '--time-limit', String(REC_LIMIT_S), remoteOf(id)]);
    const rec: Recording = { id, serial, dir, child, startedAt: Date.now(), running: true, exited: Promise.resolve() };
    rec.exited = new Promise((resolve) => {
      child.on('error', () => { rec.running = false; resolve(); });
      child.on('exit', () => { rec.running = false; resolve(); });
    });
    child.stdout?.resume();
    child.stderr?.resume();
    this.recs.set(serial, rec);
    return { startedAt: rec.startedAt };
  }

  private refuseBusy(serial: string) {
    const old = this.recs.get(serial);
    if (old) throw bad(old.running ? 'This phone is already recording.' : 'The last recording has not been saved yet: press Stop first.', 409);
  }

  /**
   * A CodeWorks restart or crash mid-recording leaves screenrecord running (up to 3 minutes) and its file on the phone.
   * No job of this process owns a cw-rec file on this phone yet (start refuses while one exists), so all of them go.
   */
  private async sweep(serial: string): Promise<void> {
    await adb(['-s', serial, 'shell', 'pkill', '-INT', '-f', recPattern()], { timeoutMs: 10_000 }).catch(() => null);
    await adb(['-s', serial, 'shell', 'rm', '-f', '/sdcard/cw-rec-*.mp4'], { timeoutMs: 10_000 }).catch(() => null);
  }

  /** dir: the uploads folder of the window pressing Stop; a recording started for another project is stopped there. */
  stop(serial: string, dir: string): Promise<SavedMedia> {
    const rec = this.recs.get(serial);
    if (!rec) return Promise.reject(bad('This phone is not recording.', 409));
    if (rec.dir !== dir) return Promise.reject(bad("This recording was started from another project's window: stop it there.", 409));
    if (!rec.stopping) rec.stopping = this.finish(rec).finally(() => { if (this.recs.get(serial) === rec) this.recs.delete(serial); });
    return rec.stopping;
  }

  /** Shutting down: end every recording and remove its file from the phone (a pull could outlast the restart). */
  async stopAll(): Promise<void> {
    await Promise.all([...this.recs.values()].map(async (rec) => {
      this.recs.delete(rec.serial);
      if (rec.stopping) { await Promise.race([rec.stopping.catch(() => null), wait(5000)]); return; }
      if (rec.running) {
        await this.interrupt(rec, 3000);
        await Promise.race([rec.exited, wait(3000)]);
        if (rec.running) rec.child.kill('SIGKILL');
      }
      await adb(['-s', rec.serial, 'shell', 'rm', '-f', remoteOf(rec.id)], { timeoutMs: 3000 }).catch(() => null);
    }));
  }

  /** SIGINT makes screenrecord finish the file properly; only this recording's process, never another tool's. */
  private interrupt(rec: Recording, timeoutMs: number) {
    return adb(['-s', rec.serial, 'shell', 'pkill', '-INT', '-f', recPattern(rec.id)], { timeoutMs }).catch(() => null);
  }

  private async finish(rec: Recording): Promise<SavedMedia> {
    const remote = remoteOf(rec.id);
    if (rec.running) {
      await this.interrupt(rec, 10_000);
      const timedOut = await Promise.race([rec.exited.then(() => false), wait(10_000).then(() => true)]);
      if (timedOut) rec.child.kill('SIGKILL');
    }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-android-'));
    try {
      const local = path.join(tmp, 'rec.mp4');
      const p = await adb(['-s', rec.serial, 'pull', remote, local], { timeoutMs: 120_000 });
      let st: fs.Stats | null = null;
      try { st = fs.lstatSync(local); } catch { /* not pulled */ }
      if (p.code !== 0 || !st?.isFile() || st.size === 0) throw bad(`Could not copy the recording from the phone${(p.stderr || p.stdout).trim() ? `: ${(p.stderr || p.stdout).trim().slice(0, 200)}` : '.'}`, 502);
      if (st.size > MAX_VIDEO) throw bad('The recording is larger than 500 MB.', 502);
      const dest = uniqueDest(rec.dir, `android-${stamp()}.mp4`);
      fs.copyFileSync(local, dest, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(dest, 0o644);
      return { path: dest, name: path.basename(dest), bytes: st.size };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      await adb(['-s', rec.serial, 'shell', 'rm', '-f', remote], { timeoutMs: 10_000 }).catch(() => null);
    }
  }
}

export const MEDIA_NAME = /^android-[\w.-]+\.(png|mp4)$/;
