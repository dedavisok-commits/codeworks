import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { buildApp } from '../src/app.js';
import androidRoutes from '../src/routes/android.js';
import androidAppsRoutes from '../src/routes/androidApps.js';
import type { Device } from '../src/services/android/adb.js';
import { androidDevices, type AndroidDevice } from '../src/services/android/devices.js';
import { KV_KEY, testPhones, type TestPhonesFile } from '../src/services/android/testPhones.js';
import { flowRuns, installing, removing } from '../src/services/android/busy.js';
import { makeCtx, type TestCtx } from './testctx.js';

// The test phone. Never a real phone, the real adb server or the real ~/android: a fake adb (a
// script), a fake adb server on an ephemeral port, and a temp CODEWORKS_ANDROID_HOME for each test.
const FAKE = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-fakeadb-testphone-'));
const FAKE_ADB = path.join(FAKE, 'adb');
const DEVICES = path.join(FAKE, 'devices.txt');
const CALLS = path.join(FAKE, 'calls.log');

// Per adb serial (the file name is the serial, URI-encoded): props/ what `shell getprop` prints (no file: the device
// isn't found), delay/ ms before it answers ("hang": never, until adb's timeout kills it), fail/ how many reads fail
// first, avd/ what `emu avd name` says (no file: the console can't be reached), pmdelay/ and installdelay/ ms before
// `pm list packages -s` and `install -r` answer. pmfail: `pm list packages -s` fails.
const ADB_SCRIPT = `#!${process.execPath}
const fs = require('fs');
const path = require('path');
const dir = process.env.FAKE_ADB_DIR;
const a = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'calls.log'), JSON.stringify(a) + '\\n');
const out = (s) => process.stdout.write(s);
const fail = (s, code) => { process.stderr.write(s); process.exit(code); };
let s = '', c = a;
if (a[0] === '-s') { s = a[1]; c = a.slice(2); }
const j = c.join(' ');
const at = (kind) => path.join(dir, kind, encodeURIComponent(s));
const get = (kind) => { try { return fs.readFileSync(at(kind), 'utf8'); } catch { return null; } };
const later = (kind, f) => { const ms = Number(get(kind) || 0); if (ms > 0) setTimeout(f, ms); else f(); };
if (j === 'version') out('Android Debug Bridge version 1.0.41\\nVersion 37.0.1-fake\\n');
else if (j === 'mdns check') out('mdns daemon version [Fake 1.0]\\n');
else if (j === 'shell getprop') {
  const n = Number(get('fail') || 0);
  if (n > 0) { fs.writeFileSync(at('fail'), String(n - 1)); fail('error: closed\\n', 1); }
  const answer = () => { const p = get('props'); if (p === null) fail("error: device '" + s + "' not found\\n", 1); else out(p); };
  const delay = get('delay');
  if (delay === 'hang') setTimeout(() => process.exit(1), 15000); // never answers (a test's adb timeout ends it first)
  else if (delay) setTimeout(answer, Number(delay));
  else answer();
}
else if (j === 'emu avd name') { const n = get('avd'); if (n === null) fail('error: could not connect to the emulator console\\n', 1); else out(n + '\\r\\nOK\\r\\n'); }
else if (j === 'shell pm list packages -s') {
  if (fs.existsSync(path.join(dir, 'pmfail'))) fail('cmd: Failure calling service package: Broken pipe (32)\\n', 255);
  later('pmdelay', () => out('package:android\\npackage:com.android.settings\\npackage:com.google.android.gms\\n'));
}
else if (c[0] === 'install' && c[1] === '-r' && c.length === 3) later('installdelay', () => out('Performing Streamed Install\\nSuccess\\n'));
else if (c[0] === 'uninstall' && c.length === 2) out('Success\\n');
else if (c[0] === 'shell' && c[1] === 'pm' && c[2] === 'clear' && c.length === 4) out('Success\\n');
else fail('fake adb: unknown ' + j + '\\n', 1);
`;

// The spare plugged in by USB (there its adb serial is its own serial number) and the owner's daily Pixel on Wi-Fi.
const SPARE = 'TEST12345';
const SPARE_LINE = `${SPARE}\tdevice usb:1-1 product:demo5eea model:DP_5000F device:demo5 transport_id:1`;
const SPARE_PROPS = { 'ro.serialno': SPARE, 'ro.product.model': 'XT-1000A', 'ro.product.manufacturer': 'democorp', 'ro.kernel.qemu': '0' };
const PIXEL = '192.168.200.101:41000';
const PIXEL_ID = '4B021FDAP000XY';
const PIXEL_LINE = `${PIXEL}\tdevice product:demo9 model:Demo_Phone_9 device:demo9 transport_id:2`;
const PIXEL_PROPS = { 'ro.serialno': PIXEL_ID, 'ro.product.model': 'Demo Phone 9', 'ro.product.manufacturer': 'Example' };
/** The spare over Wi-Fi as well (the same phone on two connections). */
const SPARE_WIFI = '192.168.200.102:41000';
const SPARE_WIFI_LINE = `${SPARE_WIFI}\tdevice product:demo5eea model:DP_5000F device:demo5 transport_id:3`;
const MARKED_SPARE = { id: SPARE, model: 'XT-1000A', manufacturer: 'democorp', markedAt: '2026-10-11T20:00:00.000Z' };

// The words the owner reads (the contract's texts, exactly).
const NOT_TEST_PHONE = 'Uninstall and Clear app data only work on the phone marked as the test phone; your daily phone is never touched this way.';
const ON_WIFI = "Mark the test phone while it's plugged in by USB. Your daily phone connects over Wi-Fi, so CodeWorks won't mark a phone that's on Wi-Fi.";
const UNREACHABLE = "CodeWorks couldn't ask this phone for its serial number (the ID built into the phone; it stays the same over USB and Wi-Fi). Check it is still connected, then try again.";
const NO_ID = "This phone doesn't give out a serial number (the ID built into the phone), so CodeWorks can't tell it apart from other phones and won't mark it as the test phone.";
const SAME_ID = "Another phone plugged in reports the same serial number, so CodeWorks can't tell them apart. Unplug the other one, then try again.";
const READ_FAILED = "CodeWorks couldn't read this phone's serial number just now (the ID built into the phone). Check it is connected, then try again.";
const SAME_ID_WIPE = "Two phones plugged in report the same serial number, so CodeWorks can't tell which one is the test phone. Unplug the other one.";

let fakeServer: net.Server;
const saved: Record<string, string | undefined> = {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | Promise<T>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await sleep(50); }
}
const calls = (): string[][] => { try { return fs.readFileSync(CALLS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
/** `adb -s S shell getprop` calls (identity reads) on this adb serial. */
const readsOf = (serial: string) => calls().filter((c) => c[0] === '-s' && c[1] === serial && c.slice(2).join(' ') === 'shell getprop').length;
/** `adb -s S shell pm list packages -s` calls (the system-app check before the live check) on this adb serial. */
const systemChecksOf = (serial: string) => calls().filter((c) => c[0] === '-s' && c[1] === serial && c.slice(2).join(' ') === 'shell pm list packages -s').length;
/** Every adb uninstall and pm clear run. */
const wipes = () => calls().filter((c) => c[2] === 'uninstall' || (c[2] === 'shell' && c[3] === 'pm' && c[4] === 'clear'));
const listed = (...lines: string[]) => fs.writeFileSync(DEVICES, lines.map((l) => l + '\n').join(''));
const put = (kind: 'props' | 'delay' | 'fail' | 'avd' | 'pmdelay' | 'installdelay', serial: string, v: string | null) => {
  const f = path.join(FAKE, kind, encodeURIComponent(serial));
  if (v === null) fs.rmSync(f, { force: true }); else fs.writeFileSync(f, v);
};
const phone = (serial: string, props: Record<string, string> | null) =>
  put('props', serial, props && Object.entries(props).map(([k, v]) => `[${k}]: [${v}]\n`).join(''));

beforeAll(async () => {
  fs.writeFileSync(FAKE_ADB, ADB_SCRIPT, { mode: 0o755 });
  fakeServer = net.createServer((sock) => {
    let buf = '';
    sock.on('data', (b) => {
      buf += b.toString('latin1');
      if (buf.length < 4) return;
      const n = parseInt(buf.slice(0, 4), 16);
      if (buf.length < 4 + n) return;
      const body = Buffer.from(fs.readFileSync(DEVICES, 'utf8'));
      sock.end(Buffer.concat([Buffer.from('OKAY' + body.length.toString(16).padStart(4, '0')), body]));
    });
  });
  await new Promise<void>((r) => fakeServer.listen(0, '127.0.0.1', () => r()));
  for (const k of ['CODEWORKS_ADB', 'CODEWORKS_ADB_PORT', 'CODEWORKS_ANDROID_HOME', 'FAKE_ADB_DIR']) saved[k] = process.env[k];
  process.env.CODEWORKS_ADB = FAKE_ADB;
  process.env.CODEWORKS_ADB_PORT = String((fakeServer.address() as AddressInfo).port);
  process.env.FAKE_ADB_DIR = FAKE;
});
afterAll(async () => {
  await new Promise((r) => fakeServer.close(r));
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  fs.rmSync(FAKE, { recursive: true, force: true });
});

describe('the test phone', () => {
  let t: TestCtx;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let home: string;
  /** The device list of every { t: 'android' } broadcast. */
  let sent: AndroidDevice[][] = [];
  const H = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: H() });
  const post = (url: string, payload: object = {}) => app.inject({ method: 'POST', url, headers: H(), payload });
  const mark = (serial: string, on: boolean) => post(`/api/android/devices/${encodeURIComponent(serial)}/test-phone`, { on });
  const wipe = (serial: string, what: 'uninstall' | 'clear', pkg = 'com.example.app') => post(`/api/android/devices/${encodeURIComponent(serial)}/apps/${pkg}/${what}`);
  const list = async (): Promise<AndroidDevice[]> => (await get('/api/android')).json().devices;
  const flag = async (serial: string) => (await list()).find((d) => d.serial === serial)?.testPhone;
  const fileText = () => fs.readFileSync(path.join(home, 'test-phones.json'), 'utf8');
  const file = (): TestPhonesFile | null => { try { return JSON.parse(fileText()); } catch { return null; } };
  const kv = () => t.ctx.kv.get<unknown>(KV_KEY, null);
  const running = () => (testPhones(t.ctx) as unknown as { reading: Map<string, unknown> }).reading.size;

  beforeEach(async () => {
    for (const k of ['props', 'delay', 'fail', 'avd', 'pmdelay', 'installdelay']) { fs.rmSync(path.join(FAKE, k), { recursive: true, force: true }); fs.mkdirSync(path.join(FAKE, k)); }
    fs.rmSync(path.join(FAKE, 'pmfail'), { force: true });
    fs.writeFileSync(CALLS, '');
    listed();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-android-home-'));
    process.env.CODEWORKS_ANDROID_HOME = home;
    t = makeCtx();
    sent = [];
    t.ctx.bus.on('broadcast', (m) => { if (m.t === 'android') sent.push((m.android as { devices: AndroidDevice[] }).devices); });
    app = await buildApp(t.ctx, [androidRoutes, androidAppsRoutes]);
    await app.ready();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    // A read still running (a device that hangs: up to 5 s) ends here, not in the next test's folders.
    await until(() => running() === 0);
    await sleep(50);
    await app.close();
    await t.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('marks and unmarks the spare by USB: the answer, kv, the device flag, test-phones.json (0644)', async () => {
    listed(SPARE_LINE, PIXEL_LINE);
    phone(SPARE, SPARE_PROPS);
    phone(PIXEL, PIXEL_PROPS);
    const r = await mark(SPARE, true);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, serial: SPARE, phoneId: SPARE, model: 'XT-1000A', manufacturer: 'democorp', testPhone: true });
    const devices: AndroidDevice[] = r.json().devices;
    expect(devices.find((d) => d.serial === SPARE)).toMatchObject({ testPhone: true, phoneId: SPARE });
    expect(devices.find((d) => d.serial === PIXEL)).toMatchObject({ testPhone: false, phoneId: PIXEL_ID });
    expect(devices.some((d) => 'serialno' in d)).toBe(false);
    const stored = kv() as Array<{ markedAt: string }>;
    expect(stored).toEqual([{ id: SPARE, model: 'XT-1000A', manufacturer: 'democorp', markedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/) }]);
    expect(await flag(SPARE)).toBe(true);
    expect(await flag(PIXEL)).toBe(false);
    // test-phones.json: the phone's serial number and how adb reaches it now; 0644, no temp file left behind.
    const f = file()!;
    expect(f.phones).toEqual([{ serialno: SPARE, model: 'XT-1000A', manufacturer: 'democorp', adbSerial: SPARE, markedAt: stored[0].markedAt }]);
    expect(Date.parse(f.updatedAt)).toBeGreaterThan(0);
    expect(fs.statSync(path.join(home, 'test-phones.json')).mode & 0o777).toBe(0o644);
    expect(fs.readdirSync(home)).toEqual(['test-phones.json']);

    const off = await mark(SPARE, false);
    expect(off.statusCode).toBe(200);
    expect(off.json()).toMatchObject({ ok: true, serial: SPARE, phoneId: SPARE, testPhone: false });
    expect((off.json().devices as AndroidDevice[]).find((d) => d.serial === SPARE)?.testPhone).toBe(false);
    expect(kv()).toEqual([]);
    expect(await flag(SPARE)).toBe(false);
    expect(file()!.phones).toEqual([]);
  });

  it('refuses a link at test-phones.json (409, nothing changed); a list read records it once, then writes once the link is gone', async () => {
    listed(SPARE_LINE);
    phone(SPARE, SPARE_PROPS);
    const target = path.join(home, 'elsewhere.json');
    fs.writeFileSync(target, 'untouched');
    fs.symlinkSync(target, path.join(home, 'test-phones.json'));
    const r = await mark(SPARE, true);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/test-phones\.json is a link or not a plain file, so CodeWorks will not write it/);
    expect(kv()).toBeNull();
    expect(fs.readFileSync(target, 'utf8')).toBe('untouched');
    expect(fs.lstatSync(path.join(home, 'test-phones.json')).isSymbolicLink()).toBe(true);
    // Marked (kv from before): every list read refuses the link too, recorded once as the last error, not on every read.
    t.ctx.kv.set(KV_KEY, [MARKED_SPARE]);
    expect(await flag(SPARE)).toBe(true);
    expect(t.ctx.health.lastError?.message).toMatch(/^test-phones\.json not updated: .*is a link or not a plain file/);
    t.ctx.health.lastError = null;
    await list();
    await list();
    expect(t.ctx.health.lastError).toBeNull();
    expect(fs.readFileSync(target, 'utf8')).toBe('untouched');
    fs.rmSync(path.join(home, 'test-phones.json'));
    await list();
    expect(file()!.phones.map((p) => p.adbSerial)).toEqual([SPARE]);
  });

  it('403 on a phone that is not marked while another one is, read live each time, and adb never uninstalls or clears there', async () => {
    listed(SPARE_LINE, PIXEL_LINE);
    phone(SPARE, SPARE_PROPS);
    phone(PIXEL, PIXEL_PROPS);
    t.ctx.kv.set(KV_KEY, [MARKED_SPARE]);
    await list();
    for (const what of ['uninstall', 'clear'] as const) {
      const n = readsOf(PIXEL);
      const r = await wipe(PIXEL, what);
      expect(r.statusCode, what).toBe(403);
      expect(r.json().error).toBe(NOT_TEST_PHONE);
      expect(readsOf(PIXEL), what).toBe(n + 1);
    }
    expect(wipes()).toEqual([]);
  });

  it('another phone answering on the same adb serial is refused (403), and the list then shows it is not the test phone', async () => {
    listed(SPARE_LINE, SPARE_WIFI_LINE);
    phone(SPARE, SPARE_PROPS);
    phone(SPARE_WIFI, SPARE_PROPS);
    t.ctx.kv.set(KV_KEY, [MARKED_SPARE]);
    // The same phone over USB and Wi-Fi: both flagged, and the file names USB.
    expect((await list()).filter((d) => d.testPhone).map((d) => d.serial)).toEqual([SPARE, SPARE_WIFI]);
    expect(file()!.phones[0].adbSerial).toBe(SPARE);
    // The daily Pixel now answers on that address and port, on the same transport (as after an adb reconnect).
    phone(SPARE_WIFI, PIXEL_PROPS);
    sent = [];
    const r = await wipe(SPARE_WIFI, 'uninstall');
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe(NOT_TEST_PHONE);
    expect(wipes()).toEqual([]);
    const after = await until(() => sent.find((l) => l.some((d) => d.serial === SPARE_WIFI && !d.testPhone)));
    expect(after.find((d) => d.serial === SPARE_WIFI)).toMatchObject({ testPhone: false, phoneId: PIXEL_ID });
    expect(after.find((d) => d.serial === SPARE)).toMatchObject({ testPhone: true, phoneId: SPARE });
  });

  it('the live check comes after the wait on the other devices: another phone answering there by then is refused (403)', async () => {
    listed(SPARE_WIFI_LINE);
    phone(SPARE_WIFI, SPARE_PROPS);
    t.ctx.kv.set(KV_KEY, [MARKED_SPARE]);
    expect(await flag(SPARE_WIFI)).toBe(true);
    // A device plugged in that never says who it is: the check waits on it until adb gives up (5 s).
    const SLOW = 'DEMOSLOW1';
    listed(SPARE_WIFI_LINE, `${SLOW}\tdevice usb:1-2 product:x model:Slow device:x transport_id:9`);
    phone(SLOW, { 'ro.serialno': SLOW, 'ro.product.model': 'Slow' });
    put('delay', SLOW, 'hang');
    const w = wipe(SPARE_WIFI, 'uninstall');
    await until(() => systemChecksOf(SPARE_WIFI));
    await sleep(1000);
    // The daily Pixel now answers on that address and port.
    phone(SPARE_WIFI, PIXEL_PROPS);
    const r = await w;
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe(NOT_TEST_PHONE);
    expect(wipes()).toEqual([]);
  });

  it('an unmark that lands while the live check waits on the other devices: the uninstall is refused (403)', async () => {
    listed(SPARE_LINE);
    phone(SPARE, SPARE_PROPS);
    t.ctx.kv.set(KV_KEY, [MARKED_SPARE]);
    await list();
    const SLOW = 'DEMOSLOW1';
    listed(SPARE_LINE, `${SLOW}\tdevice usb:1-2 product:x model:Slow device:x transport_id:9`);
    phone(SLOW, { 'ro.serialno': SLOW, 'ro.product.model': 'Slow' });
    put('delay', SLOW, 'hang'); // outlasts the unmark's own wait on it (a list read waits 1.5 s at most)
    const w = wipe(SPARE, 'uninstall');
    await until(() => systemChecksOf(SPARE));
    const off = await mark(SPARE, false);
    expect(off.statusCode).toBe(200);
    expect(kv()).toEqual([]);
    const r = await w;
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe(NOT_TEST_PHONE);
    expect(wipes()).toEqual([]);
  });

  it('another phone behind the same Wi-Fi connection (adb names another model) is read again', async () => {
    listed(SPARE_LINE, SPARE_WIFI_LINE);
    phone(SPARE, SPARE_PROPS);
    phone(SPARE_WIFI, SPARE_PROPS);
    t.ctx.kv.set(KV_KEY, [MARKED_SPARE]);
    expect(await flag(SPARE_WIFI)).toBe(true);
    phone(SPARE_WIFI, PIXEL_PROPS);
    listed(SPARE_LINE, `${SPARE_WIFI}\tdevice product:demo9 model:Demo_Phone_9 device:demo9 transport_id:3`);
    expect((await list()).find((d) => d.serial === SPARE_WIFI)).toMatchObject({ testPhone: false, phoneId: PIXEL_ID });
    expect(readsOf(SPARE_WIFI)).toBe(2);
  });

  it('refuses a system app (403) on the test phone', async () => {
    listed(SPARE_LINE);
    phone(SPARE, SPARE_PROPS);
    t.ctx.kv.set(KV_KEY, [MARKED_SPARE]);
    for (const [what, pkg] of [['uninstall', 'com.android.settings'], ['clear', 'com.google.android.gms']] as const) {
      const r = await wipe(SPARE, what, pkg);
      expect(r.statusCode, pkg).toBe(403);
      expect(r.json().error).toBe(`${pkg} is a system app (part of Android or the phone's maker). Only apps someone installed can be uninstalled or have their data cleared.`);
    }
    expect(wipes()).toEqual([]);
  });

  it("uninstalls and clears on the test phone: the exact adb commands, adb's words, the live check right before", async () => {
    listed(SPARE_LINE, PIXEL_LINE);
    phone(SPARE, SPARE_PROPS);
    phone(PIXEL, PIXEL_PROPS);
    expect((await mark(SPARE, true)).statusCode).toBe(200);
    const u = await wipe(SPARE, 'uninstall');
    expect(u.statusCode).toBe(200);
    expect(u.json()).toEqual({ ok: true, message: 'Uninstalled.', output: 'Success', package: 'com.example.app' });
    const c = await wipe(SPARE, 'clear');
    expect(c.statusCode).toBe(200);
    expect(c.json()).toEqual({ ok: true, message: 'App data cleared.', output: 'Success', package: 'com.example.app' });
    expect(wipes()).toEqual([['-s', SPARE, 'uninstall', 'com.example.app'], ['-s', SPARE, 'shell', 'pm', 'clear', 'com.example.app']]);
    const order = calls().filter((x) => x[1] === SPARE).map((x) => x.slice(2).join(' ')).slice(-6);
    expect(order).toEqual(['shell pm list packages -s', 'shell getprop', 'uninstall com.example.app', 'shell pm list packages -s', 'shell getprop', 'shell pm clear com.example.app']);
  });

  it("502 when the phone can't list its system apps, and nothing runs", async () => {
    listed(SPARE_LINE);
    phone(SPARE, SPARE_PROPS);
    t.ctx.kv.set(KV_KEY, [MARKED_SPARE]);
    await list();
    fs.writeFileSync(path.join(FAKE, 'pmfail'), '');
    const r = await wipe(SPARE, 'uninstall');
    expect(r.statusCode).toBe(502);
    expect(r.json().error).toMatch(/^Could not check whether com\.example\.app is a system app: cmd: Failure calling service package/);
    expect(wipes()).toEqual([]);
    expect(readsOf(SPARE)).toBe(1); // the list's read only: the live check comes after
  });

  it('one install, uninstall or clear at a time on a phone: 409 in plain words while another runs', async () => {
    // A temp drop folder with one APK (the install route finds the APK before it checks that the phone is free).
    const apps = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-android-apps-'));
    const savedApps = process.env.CODEWORKS_ANDROID_APPS;
    process.env.CODEWORKS_ANDROID_APPS = apps;
    try {
      const build = path.join(apps, 'com.example.app', 'builds', '5-20261011T090000');
      fs.mkdirSync(build, { recursive: true });
      fs.writeFileSync(path.join(build, 'app-debug.apk'), 'APK');
      const install = () => post(`/api/android/devices/${SPARE}/install`, { package: 'com.example.app', file: 'app-debug.apk' });
      listed(SPARE_LINE);
      phone(SPARE, SPARE_PROPS);
      t.ctx.kv.set(KV_KEY, [MARKED_SPARE]);
      await list();
      // An uninstall held at its live check (the phone takes 1.5 s to answer).
      put('delay', SPARE, '1500');
      const n = readsOf(SPARE);
      const first = wipe(SPARE, 'uninstall');
      await until(() => readsOf(SPARE) > n);
      for (const what of ['uninstall', 'clear'] as const) {
        const r = await wipe(SPARE, what);
        expect(r.statusCode, what).toBe(409);
        expect(r.json().error, what).toBe('An uninstall or clear is already running on that phone.');
      }
      const i = await install();
      expect(i.statusCode).toBe(409);
      expect(i.json().error).toBe('An uninstall or clear is running on that phone.');
      expect((await first).json()).toMatchObject({ ok: true, message: 'Uninstalled.' });
      expect(wipes()).toEqual([['-s', SPARE, 'uninstall', 'com.example.app']]);
      // An install running (1.5 s): Uninstall, Clear and a second install are refused until it ends.
      put('delay', SPARE, null);
      put('installdelay', SPARE, '1500');
      const inst = install();
      await until(() => calls().some((c) => c[2] === 'install'));
      for (const what of ['uninstall', 'clear'] as const) {
        const r = await wipe(SPARE, what);
        expect(r.statusCode, what).toBe(409);
        expect(r.json().error, what).toBe('An install is running on that phone.');
      }
      const again = await install();
      expect(again.statusCode).toBe(409);
      expect(again.json().error).toBe('An install is already running on that phone.');
      expect((await inst).json()).toMatchObject({ ok: true, message: 'Installed.' });
      expect(wipes()).toHaveLength(1);
    } finally {
      if (savedApps === undefined) delete process.env.CODEWORKS_ANDROID_APPS; else process.env.CODEWORKS_ANDROID_APPS = savedApps;
      fs.rmSync(apps, { recursive: true, force: true });
    }
  });

  it('the same phone on two connections is one phone: install, uninstall, clear and a flow are held by its own id too', async () => {
    const apps = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-android-apps-'));
    const savedApps = process.env.CODEWORKS_ANDROID_APPS;
    process.env.CODEWORKS_ANDROID_APPS = apps;
    try {
      const build = path.join(apps, 'com.example.app', 'builds', '5-20261011T090000');
      fs.mkdirSync(build, { recursive: true });
      fs.writeFileSync(path.join(build, 'app-debug.apk'), 'APK');
      const install = (serial: string) => post(`/api/android/devices/${encodeURIComponent(serial)}/install`, { package: 'com.example.app', file: 'app-debug.apk' });
      listed(SPARE_LINE, SPARE_WIFI_LINE);
      phone(SPARE, SPARE_PROPS);
      phone(SPARE_WIFI, SPARE_PROPS);
      t.ctx.kv.set(KV_KEY, [MARKED_SPARE]);
      await list();
      // An install over Wi-Fi (1.5 s): an uninstall or clear over USB is refused, and adb never wipes.
      put('installdelay', SPARE_WIFI, '1500');
      const inst = install(SPARE_WIFI);
      await until(() => calls().some((c) => c[1] === SPARE_WIFI && c[2] === 'install'));
      for (const what of ['uninstall', 'clear'] as const) {
        const r = await wipe(SPARE, what);
        expect(r.statusCode, what).toBe(409);
        expect(r.json().error, what).toBe('An install is running on that phone.');
      }
      const again = await install(SPARE);
      expect(again.statusCode).toBe(409);
      expect(again.json().error).toBe('An install is already running on that phone.');
      expect((await inst).json()).toMatchObject({ ok: true, message: 'Installed.' });
      expect(wipes()).toEqual([]);
      // A flow holding the phone by its id (as the flow route does once it has read it): an install on the other connection is refused.
      flowRuns.add(SPARE);
      try {
        const r = await install(SPARE_WIFI);
        expect(r.statusCode).toBe(409);
        expect(r.json().error).toBe('A mobile flow is running on that phone.');
        expect((await wipe(SPARE_WIFI, 'uninstall')).statusCode).toBe(409);
      } finally { flowRuns.delete(SPARE); }
      expect(calls().filter((c) => c[2] === 'install')).toHaveLength(1);
      expect(wipes()).toEqual([]);
      // Nothing left held: on USB the serial is the id, and a job never refuses its own key.
      expect([...installing, ...removing, ...flowRuns]).toEqual([]);
      expect((await install(SPARE)).json()).toMatchObject({ ok: true });
      expect((await wipe(SPARE, 'uninstall')).statusCode).toBe(200);
      // A phone that can't be read: an install is refused (502) rather than run without knowing who it is.
      phone(SPARE_WIFI, null);
      const n = calls().filter((c) => c[2] === 'install').length;
      const unread = await install(SPARE_WIFI);
      expect(unread.statusCode).toBe(502);
      expect(calls().filter((c) => c[2] === 'install')).toHaveLength(n);
    } finally {
      if (savedApps === undefined) delete process.env.CODEWORKS_ANDROID_APPS; else process.env.CODEWORKS_ANDROID_APPS = savedApps;
      fs.rmSync(apps, { recursive: true, force: true });
    }
  });

  it('400 for an `on` that is not true or false, and for a bad package', async () => {
    listed(SPARE_LINE);
    phone(SPARE, SPARE_PROPS);
    for (const body of [{}, { on: 'yes' }, { on: 1 }, { on: null }]) {
      const r = await post(`/api/android/devices/${SPARE}/test-phone`, body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
      expect(r.json().error).toBe('Say on: true or on: false.');
    }
    for (const pkg of ['bad%20pkg', 'nodots', '..%2Fx', 'com.example.app%3Brm']) {
      for (const what of ['uninstall', 'clear'] as const) {
        const r = await wipe(SPARE, what, pkg);
        expect(r.statusCode, `${what} ${pkg}`).toBe(400);
        expect(r.json().error).toBe('Bad package');
      }
    }
    expect(kv()).toBeNull();
    expect(calls().filter((c) => c[0] === '-s')).toEqual([]);
  });

  it("won't mark a phone on Wi-Fi (409, not even read), but unmarks one over Wi-Fi", async () => {
    listed(SPARE_LINE, PIXEL_LINE);
    phone(SPARE, SPARE_PROPS);
    phone(PIXEL, PIXEL_PROPS);
    const r = await mark(PIXEL, true);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe(ON_WIFI);
    expect(kv()).toBeNull();
    expect(readsOf(PIXEL)).toBe(0);
    expect(file()).toBeNull();
    // Marked earlier by mistake: unmarking works over Wi-Fi.
    t.ctx.kv.set(KV_KEY, [{ id: PIXEL_ID, model: 'Demo Phone 9', manufacturer: 'Example', markedAt: '2026-10-11T20:00:00.000Z' }]);
    expect(await flag(PIXEL)).toBe(true);
    const off = await mark(PIXEL, false);
    expect(off.statusCode).toBe(200);
    expect(off.json()).toMatchObject({ ok: true, serial: PIXEL, phoneId: PIXEL_ID, testPhone: false });
    expect(kv()).toEqual([]);
    expect(await flag(PIXEL)).toBe(false);
  });

  it("409 in plain words when a phone's serial number can't be read (no answer, or none to give)", async () => {
    const usb = (serial: string, n: number) => `${serial}\tdevice usb:1-${n} product:p${n} model:M${n} device:d${n} transport_id:${10 + n}`;
    listed(usb('DEAD0001', 2), usb('NOSERIAL1', 3), usb('NOMODEL01', 4),
      'emulator-5560\tdevice product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:15',
      'emulator-5562\tdevice product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:16');
    phone('DEAD0001', null);
    phone('NOSERIAL1', { 'ro.serialno': 'unknown', 'ro.product.model': 'Generic' });
    phone('NOMODEL01', { 'ro.serialno': 'NOMODEL01' });
    // Emulators: an AVD name that isn't one, and none in getprop with the console out of reach.
    phone('emulator-5560', { 'ro.serialno': 'EMULATOR37X2X12X0', 'ro.kernel.qemu': '1', 'ro.kernel.qemu.avd_name': 'bad name!', 'ro.product.model': 'sdk_gphone64_x86_64' });
    phone('emulator-5562', { 'ro.serialno': 'EMULATOR37X2X12X0', 'ro.boot.qemu': '1', 'ro.product.model': 'sdk_gphone64_x86_64' });
    for (const [serial, text] of [['DEAD0001', UNREACHABLE], ['NOSERIAL1', NO_ID], ['NOMODEL01', NO_ID], ['emulator-5560', NO_ID], ['emulator-5562', UNREACHABLE]]) {
      const r = await mark(serial, true);
      expect(r.statusCode, serial).toBe(409);
      expect(r.json().error, serial).toBe(text);
      expect(r.json().error, serial).not.toMatch(/getprop|ro\./);
    }
    expect(calls()).toContainEqual(['-s', 'emulator-5562', 'emu', 'avd', 'name']);
    expect(kv()).toBeNull();
    expect(file()).toBeNull();
  });

  it("unmarks by who was last read on that connection when the phone can't be read now; 409 when nothing was", async () => {
    listed(SPARE_LINE, 'DEAD0001\tdevice usb:1-2 product:p model:M device:d transport_id:12');
    phone(SPARE, SPARE_PROPS);
    expect((await mark(SPARE, true)).statusCode).toBe(200);
    put('fail', SPARE, '9');
    const off = await mark(SPARE, false);
    expect(off.statusCode).toBe(200);
    expect(off.json()).toMatchObject({ ok: true, phoneId: SPARE, model: 'XT-1000A', manufacturer: 'democorp', testPhone: false });
    expect(kv()).toEqual([]);
    expect(file()!.phones).toEqual([]);
    const r = await mark('DEAD0001', false);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe(UNREACHABLE);
  });

  it('two emulators with the same ro.serialno: marked by AVD name, only that one passes, and never in test-phones.json', async () => {
    const E1 = 'emulator-5554', E2 = 'emulator-5584';
    listed(`${E1}\tdevice product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:5`,
      `${E2}\tdevice product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:6`);
    const emu = { 'ro.serialno': 'EMULATOR37X2X12X0', 'ro.boot.qemu': '1', 'ro.product.model': 'sdk_gphone64_x86_64', 'ro.product.manufacturer': 'Example' };
    phone(E1, emu);
    put('avd', E1, 'cw-test'); // no AVD name in its getprop: asked over the emulator console
    phone(E2, { ...emu, 'ro.boot.qemu.avd_name': 'cw-e2e' });
    const r = await mark(E2, true);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ serial: E2, phoneId: 'avd:cw-e2e', model: 'sdk_gphone64_x86_64', testPhone: true });
    const devices: AndroidDevice[] = r.json().devices;
    expect(devices.find((d) => d.serial === E2)).toMatchObject({ testPhone: true, phoneId: 'avd:cw-e2e' });
    expect(devices.find((d) => d.serial === E1)).toMatchObject({ testPhone: false, phoneId: 'avd:cw-test' });
    expect(calls()).toContainEqual(['-s', E1, 'emu', 'avd', 'name']);
    expect(kv()).toEqual([{ id: 'avd:cw-e2e', model: 'sdk_gphone64_x86_64', manufacturer: 'Example', markedAt: expect.any(String) }]);
    for (const what of ['uninstall', 'clear'] as const) {
      const no = await wipe(E1, what);
      expect(no.statusCode, what).toBe(403);
      expect(no.json().error).toBe(NOT_TEST_PHONE);
    }
    expect(wipes()).toEqual([]);
    expect((await wipe(E2, 'uninstall')).json()).toMatchObject({ ok: true });
    expect(wipes()).toEqual([['-s', E2, 'uninstall', 'com.example.app']]);
    // test-phones.json is for real phones only.
    expect(file()!.phones).toEqual([]);
    expect(fileText()).not.toMatch(/avd:|emulator-|EMULATOR/);
  });

  it('two phones by USB reporting one serial number: no mark (409), no flag, no adb serial in the file, no wipe (403)', async () => {
    const A = 'AAAA0001', B = 'BBBB0002', DUP = '0123456789ABCDEF';
    listed(`${A}\tdevice usb:1-3 product:x model:Cheap_1 device:x transport_id:7`, `${B}\tdevice usb:1-4 product:x model:Cheap_1 device:x transport_id:8`);
    phone(A, { 'ro.serialno': DUP, 'ro.product.model': 'Cheap 1' });
    phone(B, { 'ro.serialno': DUP, 'ro.product.model': 'Cheap 1' });
    const r = await mark(A, true);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe(SAME_ID);
    expect(kv()).toBeNull();
    // Marked anyway (kv from before): neither is flagged, the file names no adb serial, and nothing is wiped.
    t.ctx.kv.set(KV_KEY, [{ id: DUP, model: 'Cheap 1', manufacturer: '', markedAt: '2026-10-11T20:00:00.000Z' }]);
    expect((await list()).map((d) => [d.serial, d.testPhone, d.phoneId])).toEqual([[A, false, DUP], [B, false, DUP]]);
    expect(file()!.phones).toEqual([{ serialno: DUP, model: 'Cheap 1', manufacturer: '', adbSerial: null, markedAt: '2026-10-11T20:00:00.000Z' }]);
    for (const s of [A, B]) {
      const w = await wipe(s, 'uninstall');
      expect(w.statusCode, s).toBe(403);
      expect(w.json().error).toBe(SAME_ID_WIPE);
    }
    expect(wipes()).toEqual([]);
  });

  it('a second phone reporting the same serial number that answers slowly is waited for before Uninstall (403)', async () => {
    const A = 'AAAA0001', B = 'BBBB0002', DUP = '0123456789ABCDEF';
    const lineA = `${A}\tdevice usb:1-3 product:x model:Cheap_1 device:x transport_id:7`;
    listed(lineA);
    phone(A, { 'ro.serialno': DUP, 'ro.product.model': 'Cheap 1' });
    t.ctx.kv.set(KV_KEY, [{ id: DUP, model: 'Cheap 1', manufacturer: '', markedAt: '2026-10-11T20:00:00.000Z' }]);
    expect(await flag(A)).toBe(true);
    listed(lineA, `${B}\tdevice usb:1-4 product:x model:Cheap_1 device:x transport_id:8`);
    phone(B, { 'ro.serialno': DUP, 'ro.product.model': 'Cheap 1' });
    put('delay', B, '2500'); // longer than a list read waits (1.5 s)
    const r = await wipe(A, 'uninstall');
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe(SAME_ID_WIPE);
    expect(wipes()).toEqual([]);
  });

  it('a phone reporting the same serial number whose read failed is read again at once before Mark, Uninstall or Clear (409, 403)', async () => {
    const A = 'AAAA0001', B = 'BBBB0002', DUP = '0123456789ABCDEF';
    const lineA = (transport: number) => `${A}\tdevice usb:1-3 product:x model:Cheap_1 device:x transport_id:${transport}`;
    const lineB = `${B}\tdevice usb:1-4 product:x model:Cheap_1 device:x transport_id:8`;
    phone(A, { 'ro.serialno': DUP, 'ro.product.model': 'Cheap 1' });
    phone(B, { 'ro.serialno': DUP, 'ro.product.model': 'Cheap 1' });
    // Another phone marked, so a list read asks both who they are. A's first answer fails, and a list read won't ask it
    // again for 30 s.
    t.ctx.kv.set(KV_KEY, [MARKED_SPARE]);
    listed(lineA(7), lineB);
    put('fail', A, '1');
    await list();
    expect(readsOf(A)).toBe(1);
    const r = await mark(B, true);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe(SAME_ID);
    expect(readsOf(A)).toBe(2);
    expect(kv()).toEqual([MARKED_SPARE]);
    // Marked anyway (kv from before), and A plugged in again with a first answer that fails: B is still refused.
    t.ctx.kv.set(KV_KEY, [{ id: DUP, model: 'Cheap 1', manufacturer: '', markedAt: '2026-10-11T20:00:00.000Z' }]);
    listed(lineA(17), lineB);
    put('fail', A, '1');
    await list();
    expect(readsOf(A)).toBe(3);
    for (const what of ['uninstall', 'clear'] as const) {
      const w = await wipe(B, what);
      expect(w.statusCode, what).toBe(403);
      expect(w.json().error, what).toBe(SAME_ID_WIPE);
    }
    expect(wipes()).toEqual([]);
    expect(readsOf(A)).toBe(4); // read again once, by the uninstall
  });

  it('a phone that reconnects (a new adb transport) during Uninstall or Mark is still one phone: 200, not "two phones"', async () => {
    const usb = (transport: number) => `${SPARE}\tdevice usb:1-1 product:demo5eea model:DP_5000F device:demo5 transport_id:${transport}`;
    listed(usb(1));
    phone(SPARE, SPARE_PROPS);
    t.ctx.kv.set(KV_KEY, [MARKED_SPARE]);
    await list();
    // Replugged while the uninstall checks for system apps, and a list read in between shows it on its new transport.
    put('pmdelay', SPARE, '1000');
    const w = wipe(SPARE, 'uninstall');
    await until(() => systemChecksOf(SPARE));
    listed(usb(4));
    expect((await list()).map((d) => d.transportId)).toEqual(['4']);
    const r = await w;
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, message: 'Uninstalled.' });
    expect(wipes()).toEqual([['-s', SPARE, 'uninstall', 'com.example.app']]);
    // Marking: replugged while its serial number is read live.
    t.ctx.kv.set(KV_KEY, []);
    put('delay', SPARE, '1000');
    const n = readsOf(SPARE);
    const m = mark(SPARE, true);
    await until(() => readsOf(SPARE) > n);
    listed(usb(6));
    await list();
    const mr = await m;
    expect(mr.statusCode).toBe(200);
    expect(mr.json()).toMatchObject({ phoneId: SPARE, testPhone: true });
    expect(kv()).toEqual([{ ...MARKED_SPARE, markedAt: expect.any(String) }]);
  });

  it('an unmark while a list read waits on a new device: test-phones.json ends with no phones and stays so', async () => {
    listed(SPARE_LINE);
    phone(SPARE, SPARE_PROPS);
    expect((await mark(SPARE, true)).statusCode).toBe(200);
    expect(file()!.phones.map((p) => p.serialno)).toEqual([SPARE]);
    const devs = androidDevices(t.ctx);
    const NEW = 'DEMONEW01';
    phone(NEW, { 'ro.serialno': NEW, 'ro.product.model': 'XT-2000B' });
    put('delay', SPARE, '1000'); // the unmark's live read takes a second...
    put('delay', NEW, '1400'); // ...and a device plugged in meanwhile takes longer
    const before = readsOf(SPARE);
    const unmark = mark(SPARE, false);
    await until(() => readsOf(SPARE) > before);
    listed(SPARE_LINE, `${NEW}\tdevice usb:1-2 product:demo6 model:DP_6000U device:demo6 transport_id:9`);
    // The 3 s poll reads the new device, and the unmark finishes while it waits: when the poll ends (before the route's
    // own fresh read), it must not have written the spare back.
    await devs.refresh();
    expect(kv()).toEqual([]);
    expect(file()!.phones).toEqual([]);
    expect((await unmark).statusCode).toBe(200);
    for (let i = 0; i < 3; i++) await devs.refresh();
    expect(file()!.phones).toEqual([]);
  });

  it('nothing marked: no test-phones.json is made, and one left listing a phone is emptied (as after a restart)', async () => {
    listed(SPARE_LINE);
    phone(SPARE, SPARE_PROPS);
    await list();
    expect(fs.existsSync(path.join(home, 'test-phones.json'))).toBe(false);
    fs.writeFileSync(path.join(home, 'test-phones.json'), JSON.stringify({ phones: [{ serialno: SPARE, model: 'XT-1000A', manufacturer: 'democorp', adbSerial: SPARE, markedAt: MARKED_SPARE.markedAt }], updatedAt: MARKED_SPARE.markedAt }));
    await list();
    expect(file()!.phones).toEqual([]);
    expect(fs.statSync(path.join(home, 'test-phones.json')).mode & 0o777).toBe(0o644);
    expect(readsOf(SPARE)).toBe(0);
  });

  it("a phone that can't be read just now: 502, its flag and test-phones.json stay, and the next try works", async () => {
    listed(SPARE_LINE);
    phone(SPARE, SPARE_PROPS);
    expect((await mark(SPARE, true)).statusCode).toBe(200);
    const before = fileText();
    put('fail', SPARE, '2'); // the live read and its second try 250 ms later
    const r = await wipe(SPARE, 'uninstall');
    expect(r.statusCode).toBe(502);
    expect(r.json().error).toBe(READ_FAILED);
    expect(wipes()).toEqual([]);
    expect(await flag(SPARE)).toBe(true);
    expect(fileText()).toBe(before);
    expect((await wipe(SPARE, 'uninstall')).json()).toMatchObject({ ok: true });
    // One failed read: the second try covers it.
    put('fail', SPARE, '1');
    expect((await wipe(SPARE, 'clear')).json()).toMatchObject({ ok: true });
    expect(wipes()).toHaveLength(2);
  });

  it('a device that hangs: other lookups wait at most ~1.5 s, it is read once at a time and then backs off, never flagged', async () => {
    listed(SPARE_LINE);
    phone(SPARE, SPARE_PROPS);
    t.ctx.kv.set(KV_KEY, [MARKED_SPARE]);
    const devs = androidDevices(t.ctx);
    await devs.refresh();
    const HANG = 'R5CTHANG1';
    listed(SPARE_LINE, `${HANG}\tdevice usb:1-5 product:x model:Stuck device:x transport_id:13`);
    phone(HANG, { 'ro.serialno': HANG, 'ro.product.model': 'Stuck' });
    put('delay', HANG, 'hang');
    const t0 = Date.now();
    const d = await devs.find(SPARE);
    const took = Date.now() - t0;
    expect(d?.testPhone).toBe(true);
    expect(took).toBeGreaterThanOrEqual(1400);
    expect(took).toBeLessThan(4000);
    // While it hangs, a list read joins that read (never a second at once)...
    await devs.refresh();
    expect(readsOf(HANG)).toBe(1);
    // ...and once adb gave up on it (5 s), it isn't read again on every poll.
    await until(() => running() === 0);
    for (let i = 0; i < 3; i++) await devs.refresh();
    expect(readsOf(HANG)).toBe(1);
    const h = devs.devices.find((x) => x.serial === HANG);
    expect(h).toMatchObject({ testPhone: false });
    expect(h?.phoneId).toBeUndefined();
  });

  it('a failed read is tried again after 30 s, 60, 120, 240, then every 300 s; a new connection at once', async () => {
    t.ctx.kv.set(KV_KEY, [MARKED_SPARE]);
    const tp = testPhones(t.ctx);
    const GONE: Device = { serial: 'R5CTGONE1', state: 'device', wireless: false, transportId: '30', model: 'X', product: 'x', device: 'x' }; // never answers
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    await tp.decorate([GONE]);
    let n = 1;
    expect(readsOf(GONE.serial)).toBe(n);
    for (const wait of [30, 60, 120, 240, 300, 300]) {
      now += (wait - 1) * 1000;
      await tp.decorate([GONE]);
      expect(readsOf(GONE.serial), `before ${wait} s`).toBe(n);
      now += 2000;
      await tp.decorate([GONE]);
      expect(readsOf(GONE.serial), `after ${wait} s`).toBe(++n);
    }
    const again = { ...GONE, transportId: '31' };
    await tp.decorate([again]);
    expect(readsOf(GONE.serial)).toBe(++n);
    now += 29_000;
    await tp.decorate([again]);
    expect(readsOf(GONE.serial)).toBe(n);
    now += 2000;
    await tp.decorate([again]);
    expect(readsOf(GONE.serial)).toBe(n + 1);
  });

  it('a device that answers after the list went out gets a broadcast of its own', async () => {
    listed(SPARE_LINE);
    phone(SPARE, SPARE_PROPS);
    t.ctx.kv.set(KV_KEY, [MARKED_SPARE]);
    const devs = androidDevices(t.ctx);
    await devs.refresh();
    listed(SPARE_LINE, SPARE_WIFI_LINE);
    phone(SPARE_WIFI, SPARE_PROPS);
    put('delay', SPARE_WIFI, '2200');
    const l = await devs.refresh();
    expect(l.find((d) => d.serial === SPARE_WIFI)).toMatchObject({ testPhone: false });
    const n = sent.length;
    const later = await until(() => sent.slice(n).find((x) => x.some((d) => d.serial === SPARE_WIFI && d.testPhone)));
    expect(later.find((d) => d.serial === SPARE_WIFI)).toMatchObject({ testPhone: true, phoneId: SPARE });
    expect(readsOf(SPARE_WIFI)).toBe(1);
  });

  it('a marked USB phone that comes back offline or unauthorized keeps its flag; Wi-Fi and emulator serials never get it so', async () => {
    listed(SPARE_LINE);
    phone(SPARE, SPARE_PROPS);
    const MDNS = 'adb-TEST12345-AbCdEf._adb-tls-connect._tcp';
    t.ctx.kv.set(KV_KEY, [MARKED_SPARE, { ...MARKED_SPARE, id: 'emulator-5556' }, { ...MARKED_SPARE, id: MDNS }]);
    expect(await flag(SPARE)).toBe(true);
    listed();
    expect(await list()).toEqual([]);
    for (const state of ['offline', 'unauthorized']) {
      listed(`${SPARE}\t${state} usb:1-1 transport_id:20`, `emulator-5556\t${state} transport_id:21`, `${MDNS}\t${state} transport_id:22`);
      expect((await list()).map((d) => [d.serial, d.testPhone]), state).toEqual([[SPARE, true], ['emulator-5556', false], [MDNS, false]]);
      // The file only names a phone that is ready.
      expect(file()!.phones.find((p) => p.serialno === SPARE)?.adbSerial, state).toBeNull();
    }
    expect(readsOf(SPARE)).toBe(1); // offline and unauthorized phones are never asked
  });

  it('nothing marked: no device is asked who it is', async () => {
    listed(SPARE_LINE, PIXEL_LINE, 'emulator-5554\tdevice product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:5');
    phone(SPARE, SPARE_PROPS);
    phone(PIXEL, PIXEL_PROPS);
    const devs = androidDevices(t.ctx);
    for (let i = 0; i < 3; i++) await devs.refresh();
    const l = await list();
    expect(l.map((d) => d.testPhone)).toEqual([false, false, false]);
    expect(l.some((d) => 'phoneId' in d)).toBe(false);
    expect(calls().filter((c) => c[0] === '-s')).toEqual([]);
  });

  it('kv entries that are junk are ignored', async () => {
    listed(SPARE_LINE, PIXEL_LINE);
    phone(SPARE, SPARE_PROPS);
    phone(PIXEL, PIXEL_PROPS);
    t.ctx.kv.set(KV_KEY, [null, SPARE, 42, [], { id: 5, serialno: SPARE }, { id: 'bad id!' }, { id: 'unknown' }, { id: 'avd:-x' }, { id: PIXEL },
      { serialno: 'bad id!' }, { id: SPARE, model: 7, manufacturer: null, markedAt: 5 }, { id: SPARE, model: 'again', manufacturer: 'again', markedAt: 'again' }]);
    expect(testPhones(t.ctx).list()).toEqual([{ id: SPARE, model: '', manufacturer: '', markedAt: '' }]);
    expect((await list()).map((d) => [d.serial, d.testPhone])).toEqual([[SPARE, true], [PIXEL, false]]);
    t.ctx.kv.set(KV_KEY, { id: SPARE });
    expect(testPhones(t.ctx).list()).toEqual([]);
    expect(await flag(SPARE)).toBe(false);
  });

  it('a mark stored before phoneIds (as serialno) still counts and is stored as id on the next mark; an old emulator one names nothing', async () => {
    listed(SPARE_LINE);
    phone(SPARE, SPARE_PROPS);
    t.ctx.kv.set(KV_KEY, [{ serialno: SPARE, model: 'XT-1000A', manufacturer: 'democorp', markedAt: MARKED_SPARE.markedAt },
      { serialno: 'EMULATOR37X2X12X0', model: 'sdk_gphone64_x86_64', manufacturer: 'Example', markedAt: MARKED_SPARE.markedAt }]);
    expect(testPhones(t.ctx).list()).toEqual([MARKED_SPARE]);
    expect(await flag(SPARE)).toBe(true);
    expect(file()!.phones.map((p) => [p.serialno, p.adbSerial])).toEqual([[SPARE, SPARE]]);
    expect((await mark(SPARE, true)).statusCode).toBe(200);
    expect(kv()).toEqual([MARKED_SPARE]);
  });
});
