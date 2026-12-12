import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { adb, flatText, parseGetprop, type Device } from './adb.js';
import { AVD_RE } from './emulator.js';
import { profile } from '../../profile/index.js';

/**
 * The test phone: a spare Android phone that stays plugged into this server by USB,
 * which CodeWorks may uninstall apps from and clear app data on, and which app sessions may use for their tests. A
 * daily phone (on Wi-Fi) keeps every protection CodeWorks has, so a phone is only marked over USB.
 *
 * A device is known by who it is (its phoneId), not by its adb serial, which is only how adb reaches it right now:
 * - a real phone: its serial number (`ro.serialno`), the same over USB and Wi-Fi and across reconnects;
 * - an emulator: `avd:<AVD name>`, because every emulator of one emulator version reports the same ro.serialno
 *   (EMULATOR37X2X12X0 here).
 * The marked devices live in kv `androidTestPhones`. ~/android/test-phones.json tells app sessions which real phone
 * they may use and its current adb serial (emulators are never listed; rewritten atomically, never through a link).
 */

export interface TestPhone { id: string; model: string; manufacturer: string; markedAt: string }
export interface AndroidDevice extends Device { testPhone: boolean; phoneId?: string }
export interface TestPhonesFile {
  phones: Array<{ serialno: string; model: string; manufacturer: string; adbSerial: string | null; markedAt: string }>;
  updatedAt: string;
}
/** Who a device is, or why that can't be told: `unreachable` (the adb call failed or timed out) or `no-id` (it answered without a usable identity). */
export type Identity = { ok: true; id: string; model: string; manufacturer: string } | { ok: false; why: 'unreachable' | 'no-id' };

export const KV_KEY = 'androidTestPhones';
export const TEST_PHONES_FILE = 'test-phones.json';
/** What a real phone's serial number may look like (letters, digits, dot, underscore, dash). */
export const SERIALNO_RE = /^[\w.-]{1,64}$/;
export const NOT_TEST_PHONE = 'Uninstall and Clear app data only work on the phone marked as the test phone; your daily phone is never touched this way.';
const ON_WIFI = "Mark the test phone while it's plugged in by USB. Your daily phone connects over Wi-Fi, so CodeWorks won't mark a phone that's on Wi-Fi.";
const UNREACHABLE = "CodeWorks couldn't ask this phone for its serial number (the ID built into the phone; it stays the same over USB and Wi-Fi). Check it is still connected, then try again.";
const NO_ID = "This phone doesn't give out a serial number (the ID built into the phone), so CodeWorks can't tell it apart from other phones and won't mark it as the test phone.";
const SAME_ID = "Another phone plugged in reports the same serial number, so CodeWorks can't tell them apart. Unplug the other one, then try again.";
const READ_FAILED = "CodeWorks couldn't read this phone's serial number just now (the ID built into the phone). Check it is connected, then try again.";
const SAME_ID_WIPE = "Two phones plugged in report the same serial number, so CodeWorks can't tell which one is the test phone. Unplug the other one.";
/** How long a read of the device list waits for identity reads (healthy phones answer well inside it; the rest go on). */
const READ_BUDGET_MS = 1500;
/** A failed identity read is tried again after 30 s, then 60, 120, 240, and 300 s at most (a new transport starts over). */
const retryAfter = (fails: number) => Math.min(30_000 * 2 ** (fails - 1), 300_000);

/** The folder test-phones.json lives in (tests point it at a temp folder). */
export function androidHome(): string { return process.env.CODEWORKS_ANDROID_HOME || profile().androidHome; }
/** Tests never touch the real ~/android: without CODEWORKS_ANDROID_HOME the file is neither looked at nor written under vitest. */
const realHomeInTests = () => !process.env.CODEWORKS_ANDROID_HOME && !!process.env.VITEST;

const bad = (msg: string, statusCode = 400) => Object.assign(new Error(msg), { statusCode });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const validSerialno = (v: unknown): v is string => typeof v === 'string' && SERIALNO_RE.test(v) && !/^(unknown|null)$/i.test(v);
/** A phoneId: a real phone's serial number, or avd:<AVD name> for an emulator. */
export const validPhoneId = (v: unknown): v is string => validSerialno(v) || (typeof v === 'string' && v.startsWith('avd:') && AVD_RE.test(v.slice(4)));
const emulatorSerial = (serial: string) => /^emulator-\d+$/.test(serial);

/**
 * Who this device is, read live: ONE `adb -s S shell getprop` (the whole list: `getprop A B` would take B as A's
 * default, not a second name). An emulator (ro.boot.qemu or ro.kernel.qemu is 1, or an emulator-N serial) is its AVD
 * name, from getprop or, for emulator-N serials only, `adb -s S emu avd name`; a real phone is its ro.serialno. The
 * same read for marking, for the device list and for the check before Uninstall and Clear.
 */
export async function readIdentity(serial: string): Promise<Identity> {
  const r = await adb(['-s', serial, 'shell', 'getprop'], { timeoutMs: 5000 }).catch(() => null);
  if (!r || r.code !== 0) return { ok: false, why: 'unreachable' };
  const p = parseGetprop(r.stdout);
  const model = flatText(p['ro.product.model'] ?? '', 80);
  const manufacturer = flatText(p['ro.product.manufacturer'] ?? '', 80);
  if (p['ro.boot.qemu'] === '1' || p['ro.kernel.qemu'] === '1' || emulatorSerial(serial)) {
    let avd = p['ro.boot.qemu.avd_name'] || p['ro.kernel.qemu.avd_name'] || '';
    if (!avd && emulatorSerial(serial)) {
      const e = await adb(['-s', serial, 'emu', 'avd', 'name'], { timeoutMs: 3000 }).catch(() => null);
      if (!e || e.code !== 0) return { ok: false, why: 'unreachable' };
      avd = e.stdout.split('\n')[0].trim();
    }
    return AVD_RE.test(avd) ? { ok: true, id: `avd:${avd}`, model, manufacturer } : { ok: false, why: 'no-id' };
  }
  const serialno = (p['ro.serialno'] ?? '').trim();
  return validSerialno(serialno) ? { ok: true, id: serialno, model, manufacturer } : { ok: false, why: 'no-id' };
}

/** Write test-phones.json: a temp file in the same folder (O_EXCL, O_NOFOLLOW, 0644), then rename. Never through a link. */
export function writeTestPhonesFile(body: TestPhonesFile, dir = androidHome()): void {
  if (realHomeInTests()) return;
  let st: fs.Stats | null = null;
  try { st = fs.lstatSync(dir); } catch { /* missing: made below */ }
  if (!st) { fs.mkdirSync(dir, { recursive: true, mode: 0o755 }); st = fs.lstatSync(dir); }
  if (!st.isDirectory()) throw bad(`${dir} is not a plain folder, so CodeWorks will not write ${TEST_PHONES_FILE} there.`, 409);
  checkTestPhonesFile(dir);
  const file = path.join(dir, TEST_PHONES_FILE);
  const tmp = path.join(dir, `.${TEST_PHONES_FILE}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o644);
  try {
    try { fs.writeSync(fd, JSON.stringify(body, null, 2) + '\n'); fs.fchmodSync(fd, 0o644); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

/** A test-phones.json that is a link (or anything but a plain file) is refused: 409 in plain words. */
export function checkTestPhonesFile(dir = androidHome()): void {
  if (realHomeInTests()) return;
  const file = path.join(dir, TEST_PHONES_FILE);
  let st: fs.Stats;
  try { st = fs.lstatSync(file); } catch { return; }
  if (!st.isFile()) throw bad(`${file} is a link or not a plain file, so CodeWorks will not write it. Remove it and try again.`, 409);
}

/** Whether anything is at test-phones.json (a link too: writing then refuses it). */
function testPhonesFileExists(dir = androidHome()): boolean {
  if (realHomeInTests()) return false;
  try { fs.lstatSync(path.join(dir, TEST_PHONES_FILE)); return true; } catch { return false; }
}

/** Wait for p, but at most ms (p goes on). */
function atMost(p: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    const done = () => { clearTimeout(t); resolve(); };
    p.then(done, done);
  });
}

/** What was read on one transport: who the device is, or a failed read (and when the next may start). */
interface CacheEntry { id: string | null; fails: number; retryAt: number }
/** An identity read running; `waiters` counts the callers waiting on it right now. */
interface Read { done: Promise<void>; waiters: number }

export class TestPhones {
  /** keyOf(device) → what was read on that transport, for the transports listed now. */
  private cache = new Map<string, CacheEntry>();
  /** Identity reads running, by keyOf(device): never two at once for one transport. */
  private reading = new Map<string, Read>();
  /** The last device list seen. */
  private seen: Device[] = [];
  /** The last test-phones.json phones written (without updatedAt). */
  private lastFile = '';
  /** The last write failure recorded in health.lastError (once per message, forgotten after a good write). */
  private syncError = '';
  /** Marks and unmarks, one at a time. */
  private queue: Promise<unknown> = Promise.resolve();
  private notifying = false;
  /** Called when a read that finished after its list went out found who a device is (AndroidDevices publishes again). */
  onChange: (() => void) | null = null;

  constructor(private ctx: Ctx) {}

  /** The marked devices (kv), checked field by field: junk and repeats are dropped. */
  list(): TestPhone[] {
    const raw = this.ctx.kv.get<unknown>(KV_KEY, []);
    if (!Array.isArray(raw)) return [];
    const out: TestPhone[] = [];
    for (const p of raw as Array<Record<string, unknown>>) {
      if (!p || typeof p !== 'object') continue;
      // A mark stored before phoneIds (the spare's, 2026-10-12) named the phone `serialno`; the next mark or unmark
      // stores it as `id`. An emulator's old one (EMULATOR..., its version) names no device any more.
      const id = p.id === undefined && typeof p.serialno === 'string' && !/^EMULATOR\d/.test(p.serialno) ? p.serialno : p.id;
      if (!validPhoneId(id) || out.some((x) => x.id === id)) continue;
      out.push({
        id, model: typeof p.model === 'string' ? flatText(p.model, 80) : '',
        manufacturer: typeof p.manufacturer === 'string' ? flatText(p.manufacturer, 80) : '',
        markedAt: typeof p.markedAt === 'string' ? p.markedAt.slice(0, 40) : '',
      });
    }
    return out;
  }

  isMarked(id: string | null | undefined): boolean {
    return !!id && this.list().some((p) => p.id === id);
  }

  /** Who this device is, as last read on its current transport, if known. */
  phoneIdOf(d: Device): string | null { return this.cache.get(keyOf(d))?.id ?? null; }

  /** Remember who a live read found on this device's transport. */
  private remember(d: Device, id: string): void { this.cache.set(keyOf(d), { id, fails: 0, retryAt: 0 }); }

  /**
   * The device list with `testPhone` (and `phoneId` when known), on every read of the list (every 3 s). While a device
   * is marked, each online device is asked who it is once per transport (after a failed read, again later, backing
   * off); this waits for those reads at most 1.5 s, and one that answers later makes AndroidDevices publish again
   * (until then that device isn't flagged: the safe side). Nothing marked: no adb call. Also keeps test-phones.json
   * current.
   */
  async decorate(devices: Device[]): Promise<AndroidDevice[]> {
    this.seen = devices;
    const keys = new Set(devices.map(keyOf));
    for (const k of [...this.cache.keys()]) if (!keys.has(k)) this.cache.delete(k);
    if (this.list().length) await this.readAll(devices.filter((d) => d.state === 'device'), { ms: READ_BUDGET_MS });
    // The marks are read again after the wait, and the file written with no await in between: an unmark that finished
    // meanwhile is never undone.
    const marked = this.list();
    const ids = new Set(marked.map((p) => p.id));
    const twice = this.ambiguous(devices);
    const out = devices.map((d): AndroidDevice => {
      const id = this.phoneIdOf(d);
      // Offline or unauthorized, with nothing read on this transport: on USB the adb serial is the phone's own serial
      // number (never so over Wi-Fi or for an emulator-N serial, which other devices reuse).
      const bySerial = !id && d.state !== 'device' && !d.wireless && !emulatorSerial(d.serial) && validSerialno(d.serial) ? d.serial : null;
      const who = id ?? bySerial;
      return { ...d, testPhone: !!who && ids.has(who) && !twice.has(who), ...(id ? { phoneId: id } : {}) };
    });
    if (marked.length || this.lastFile || testPhonesFileExists()) {
      try { this.syncFile(marked, devices); this.syncError = ''; }
      catch (e) {
        // Any write failure (a link, a bad folder, a full disk): tried again on every read of the list until it works,
        // and recorded once per message as the server's last error (the System panel shows it).
        const msg = (e as Error).message;
        if (msg !== this.syncError) { this.syncError = msg; this.ctx.health.lastError = { message: `${TEST_PHONES_FILE} not updated: ${msg}`, at: Date.now() }; }
      }
    }
    return out;
  }

  /**
   * Read who these devices are where that isn't known for their transport (after a failed read: once its wait is over,
   * or at once with `force`), waiting at most `ms`.
   */
  private async readAll(devices: Device[], o: { ms?: number; force?: boolean } = {}): Promise<void> {
    const now = Date.now();
    const jobs = devices.filter((d) => { const c = this.cache.get(keyOf(d)); return !c || (c.id === null && (o.force || now >= c.retryAt)); }).map((d) => this.read(d));
    if (!jobs.length) return;
    for (const j of jobs) j.waiters++;
    const all = Promise.all(jobs.map((j) => j.done));
    await (o.ms === undefined ? all : atMost(all, o.ms));
    for (const j of jobs) j.waiters--;
  }

  /** One identity read per transport at a time; what it finds is kept only while that transport is still listed. */
  private read(d: Device): Read {
    const key = keyOf(d);
    const running = this.reading.get(key);
    if (running) return running;
    const job: Read = { done: Promise.resolve(), waiters: 0 };
    job.done = readIdentity(d.serial).then((r) => {
      this.reading.delete(key);
      const c = this.cache.get(key);
      // Who a live check found on this transport meanwhile stays.
      if (!this.seen.some((x) => keyOf(x) === key) || c?.id) return;
      if (r.ok) this.cache.set(key, { id: r.id, fails: 0, retryAt: 0 });
      else { const fails = (c?.fails ?? 0) + 1; this.cache.set(key, { id: null, fails, retryAt: Date.now() + retryAfter(fails) }); }
      // Found after its list went out (nobody waits on it any more): publish again, once for all that answer together.
      if (r.ok && !job.waiters) this.changed();
    });
    this.reading.set(key, job);
    return job;
  }

  private changed(): void {
    if (this.notifying) return;
    this.notifying = true;
    setTimeout(() => { this.notifying = false; this.onChange?.(); }, 0);
  }

  /**
   * The ids that two or more listed devices report while online over USB or as emulators: those devices can't be told
   * apart (two emulators of one AVD, phones with a made-up serial). The same phone over USB and Wi-Fi at once is fine.
   * Only devices whose identity is known count; one not read yet on its transport, or whose read failed, is left out.
   */
  private ambiguous(devices: Device[]): Set<string> {
    const once = new Set<string>(), twice = new Set<string>();
    for (const d of devices) {
      const id = d.state === 'device' && !d.wireless ? this.phoneIdOf(d) : null;
      if (id) (once.has(id) ? twice : once).add(id);
    }
    return twice;
  }

  /**
   * The last list seen, with this device in it: it takes the place of any listed transport of its adb serial (a phone
   * that reconnected meanwhile is still one phone).
   */
  private listWith(d: Device): Device[] {
    return [...this.seen.filter((x) => x.serial !== d.serial), d];
  }

  /**
   * The others listed (any transport of this device's adb serial is this device), online over USB or as emulators, read
   * where who they are isn't known yet; one whose read failed is read again at once (for `ambiguous`).
   */
  private readOthers(d: Device): Promise<void> {
    return this.readAll(this.seen.filter((x) => x.serial !== d.serial && x.state === 'device' && !x.wireless), { force: true });
  }

  /** test-phones.json for these marks and this device list: real phones only, each with the adb serial that reaches it now. */
  fileFor(marked: TestPhone[], devices: Device[] = this.seen): TestPhonesFile {
    const twice = this.ambiguous(devices);
    const adbSerialOf = (id: string): string | null => {
      if (twice.has(id)) return null;
      const on = devices.filter((d) => d.state === 'device' && this.phoneIdOf(d) === id);
      // The same phone over USB and Wi-Fi at once: USB first (it doesn't drop).
      return (on.find((d) => !d.wireless) ?? on[0])?.serial ?? null;
    };
    return {
      phones: marked.filter((p) => !p.id.startsWith('avd:'))
        .map((p) => ({ serialno: p.id, model: p.model, manufacturer: p.manufacturer, adbSerial: adbSerialOf(p.id), markedAt: p.markedAt })),
      updatedAt: new Date().toISOString(),
    };
  }

  /** Write the file when its contents (not counting updatedAt) changed, or always when `force`. */
  syncFile(marked: TestPhone[], devices: Device[] = this.seen, force = false): void {
    const body = this.fileFor(marked, devices);
    const same = JSON.stringify(body.phones);
    if (!force && same === this.lastFile) return;
    writeTestPhonesFile(body);
    this.lastFile = same;
  }

  /**
   * Mark or unmark the device adb reaches as `d` (online), by who it is, read live; one at a time. Marking: 409 over
   * Wi-Fi, when it can't be read or gives no model, or when another device plugged in reports the same id. Unmarking
   * works over any connection, by who was last read on this transport when it can't be read now. The file is written
   * before kv changes, so a refused write changes nothing.
   */
  set(d: Device, on: boolean): Promise<{ phoneId: string; model: string; manufacturer: string; testPhone: boolean; phones: TestPhone[] }> {
    const run = this.queue.then(() => this.setNow(d, on));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async setNow(d: Device, on: boolean): Promise<{ phoneId: string; model: string; manufacturer: string; testPhone: boolean; phones: TestPhone[] }> {
    if (on && d.wireless) throw bad(ON_WIFI, 409);
    const r = await readIdentity(d.serial);
    let who: { id: string; model: string; manufacturer: string };
    if (r.ok && (r.model || !on)) {
      this.remember(d, r.id);
      who = { id: r.id, model: r.model, manufacturer: r.manufacturer };
    } else if (on) throw bad(!r.ok && r.why === 'unreachable' ? UNREACHABLE : NO_ID, 409);
    else {
      // Unmarking only takes permission away: by who was last read on this transport.
      const id = this.phoneIdOf(d);
      if (!id) throw bad(UNREACHABLE, 409);
      const p = this.list().find((x) => x.id === id);
      who = { id, model: p?.model ?? '', manufacturer: p?.manufacturer ?? '' };
    }
    if (on) {
      await this.readOthers(d);
      if (this.ambiguous(this.listWith(d)).has(who.id)) throw bad(SAME_ID, 409);
    }
    const now = this.list();
    const next = on
      ? [...now.filter((p) => p.id !== who.id), { ...who, markedAt: now.find((p) => p.id === who.id)?.markedAt ?? new Date().toISOString() }]
      : now.filter((p) => p.id !== who.id);
    checkTestPhonesFile();
    this.syncFile(next, this.listWith(d), true);
    this.ctx.kv.set(KV_KEY, next);
    return { phoneId: who.id, model: who.model, manufacturer: who.manufacturer, testPhone: on, phones: next };
  }

  /**
   * The live check right before Uninstall or Clear app data. The other devices plugged in are read first (for the
   * duplicate check); then who this device is, read now, the last adb call before Uninstall or Clear (once more 250 ms
   * later if that fails; 502 when it still can't be read, and what was known about the device stays as it was). 403
   * when that isn't a marked device (another phone on the same adb serial, an unmarked phone), or two devices plugged
   * in report it.
   */
  async requireTestPhone(d: Device): Promise<string> {
    // The others first (that can take seconds): nothing may wait between the live read below and Uninstall or Clear.
    await this.readOthers(d);
    let r = await readIdentity(d.serial);
    if (!r.ok) { await sleep(250); r = await readIdentity(d.serial); }
    if (!r.ok) throw bad(READ_FAILED, 502);
    if (r.id !== this.phoneIdOf(d)) this.remember(d, r.id);
    if (!this.isMarked(r.id)) throw bad(NOT_TEST_PHONE, 403);
    if (this.ambiguous(this.listWith(d)).has(r.id)) throw bad(SAME_ID_WIPE, 403);
    return r.id;
  }
}

/** A transport and what adb says about the phone on it: a reconnect, or another phone behind the same TCP transport, is read again. */
const keyOf = (d: Device) => `${d.serial}#${d.transportId ?? ''}#${d.model ?? ''}#${d.product ?? ''}#${d.device ?? ''}`;

const instances = new WeakMap<object, TestPhones>();
export function testPhones(ctx: Ctx): TestPhones {
  let t = instances.get(ctx);
  if (!t) { t = new TestPhones(ctx); instances.set(ctx, t); }
  return t;
}
