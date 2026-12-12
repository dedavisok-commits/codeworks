import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { buildApp } from '../src/app.js';
import androidEmulatorRoutes from '../src/routes/androidEmulator.js';
import { Emulators, FIRST_PORT, kvmMessage, parseEmulatorArgs, parseIni, scanAvds, scanProcesses } from '../src/services/android/emulator.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Never the real SDK, AVDs, KVM, adb server or a phone: a temp SDK with a fake emulator, a temp AVD home, a temp file
// standing in for /dev/kvm, a fake adb (CODEWORKS_ADB) and a fake adb server (CODEWORKS_ADB_PORT).
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-emu-'));
const SDK = path.join(T, 'sdk');
const AVD = path.join(T, 'avd');
const FAKE = path.join(T, 'fake');
const EMUS = path.join(FAKE, 'emus');
const DEVICES = path.join(FAKE, 'devices.txt');
const CALLS = path.join(FAKE, 'calls.log');
const KVM = path.join(T, 'kvm');

// The fake emulator records its arguments and env, writes to the log, and runs until SIGTERM. An AVD called
// "broken" fails at once, like a missing system image.
const EMULATOR = `#!${process.execPath}
const fs = require('fs');
const path = require('path');
const a = process.argv.slice(2);
const avd = a[a.indexOf('-avd') + 1];
const pi = a.indexOf('-port');
const dir = process.env.FAKE_EMU_DIR;
console.log('INFO | fake emulator for ' + avd);
if (avd === 'broken') { console.log('PANIC: Missing emulator engine program for x86_64 CPU.'); process.exit(1); }
fs.writeFileSync(path.join(dir, 'emus', avd + '.json'), JSON.stringify({ pid: process.pid, port: pi >= 0 ? Number(a[pi + 1]) : null, args: a,
  env: { ANDROID_AVD_HOME: process.env.ANDROID_AVD_HOME, ANDROID_HOME: process.env.ANDROID_HOME, ANDROID_ADB_SERVER_PORT: process.env.ANDROID_ADB_SERVER_PORT } }));
process.on('SIGTERM', () => process.exit(0));
setInterval(() => {}, 1000);
`;

// The fake adb: \`-s emulator-P emu kill\` ends the fake emulator on port P (or the one serials.json names);
// \`emu avd name\` answers from serials.json.
const ADB = `#!${process.execPath}
const fs = require('fs');
const path = require('path');
const dir = process.env.FAKE_EMU_DIR;
const a = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'calls.log'), JSON.stringify(a) + '\\n');
const serial = a[0] === '-s' ? a[1] : null;
const c = (a[0] === '-s' ? a.slice(2) : a).join(' ');
let map = {};
try { map = JSON.parse(fs.readFileSync(path.join(dir, 'serials.json'), 'utf8')); } catch {}
const emus = fs.readdirSync(path.join(dir, 'emus')).map((f) => ({ avd: f.slice(0, -5), ...JSON.parse(fs.readFileSync(path.join(dir, 'emus', f), 'utf8')) }));
const port = serial && /^emulator-(\\d+)$/.exec(serial) ? Number(serial.slice(9)) : null;
const emu = emus.find((e) => e.port === port) || emus.find((e) => e.avd === map[serial]);
if (c === 'emu avd name') { if (!emu) { process.stderr.write('error: device not found\\n'); process.exit(1); } process.stdout.write(emu.avd + '\\nOK\\n'); }
else if (c === 'emu kill') {
  if (!emu) { process.stderr.write('error: could not connect to TCP port ' + port + '\\n'); process.exit(1); }
  try { process.kill(emu.pid, 'SIGTERM'); } catch {}
  fs.rmSync(path.join(dir, 'emus', emu.avd + '.json'));
  process.stdout.write('OK: killing emulator, bye bye\\nOK\\n');
}
else { process.stderr.write('fake adb: unknown ' + c + '\\n'); process.exit(1); }
`;

let fakeServer: net.Server;
let t: TestCtx;
let app: Awaited<ReturnType<typeof buildApp>>;
const H = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf });
const extraPids: number[] = [];
const calls = (): string[][] => { try { return fs.readFileSync(CALLS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const emu = (avd: string) => { try { return JSON.parse(fs.readFileSync(path.join(EMUS, `${avd}.json`), 'utf8')); } catch { return null; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | Promise<T>, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await sleep(50); }
}
const gone = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };

beforeAll(async () => {
  for (const d of [path.join(SDK, 'emulator'), AVD, EMUS]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(SDK, 'emulator', 'emulator'), EMULATOR, { mode: 0o755 });
  fs.writeFileSync(path.join(FAKE, 'adb'), ADB, { mode: 0o755 });
  fs.writeFileSync(KVM, '');
  fs.writeFileSync(DEVICES, '');
  for (const [name, target] of [['fake-a', 'android-35'], ['fake-b', 'android-36'], ['fake-c', 'android-35'], ['broken', 'android-35']]) {
    fs.writeFileSync(path.join(AVD, `${name}.ini`), `avd.ini.encoding=UTF-8\npath=${AVD}/${name}.avd\ntarget=${target}\n`);
    fs.mkdirSync(path.join(AVD, `${name}.avd`));
  }
  fs.writeFileSync(path.join(AVD, 'odd.ini'), 'path=/x\ntarget=android 35; rm -rf\n');
  fs.writeFileSync(path.join(AVD, 'bad name.ini'), 'target=android-35\n');
  fs.writeFileSync(path.join(AVD, 'notes.txt'), 'x');
  fs.symlinkSync(path.join(AVD, 'fake-a.ini'), path.join(AVD, 'linked.ini'));
  fakeServer = net.createServer((sock) => {
    let buf = '';
    sock.on('data', (b) => {
      buf += b.toString('latin1');
      if (buf.length < 4 || buf.length < 4 + parseInt(buf.slice(0, 4), 16)) return;
      const body = Buffer.from(fs.readFileSync(DEVICES, 'utf8'));
      sock.end(Buffer.concat([Buffer.from('OKAY' + body.length.toString(16).padStart(4, '0')), body]));
    });
  });
  await new Promise<void>((r) => fakeServer.listen(0, '127.0.0.1', () => r()));
  Object.assign(process.env, {
    CODEWORKS_ANDROID_SDK: SDK, CODEWORKS_AVD_HOME: AVD, CODEWORKS_KVM_DEVICE: KVM, CODEWORKS_ADB: path.join(FAKE, 'adb'),
    CODEWORKS_ADB_PORT: String((fakeServer.address() as AddressInfo).port), FAKE_EMU_DIR: FAKE,
  });
  t = makeCtx();
  app = await buildApp(t.ctx, [androidEmulatorRoutes]);
});

afterAll(async () => {
  for (const f of fs.readdirSync(EMUS)) { try { process.kill(JSON.parse(fs.readFileSync(path.join(EMUS, f), 'utf8')).pid, 'SIGKILL'); } catch { /* gone */ } }
  for (const pid of extraPids) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  await app.close();
  await new Promise((r) => fakeServer.close(r));
  await t.cleanup();
  fs.rmSync(T, { recursive: true, force: true });
});

describe('emulator parsing', () => {
  it('reads AVD .ini files: plain files with good names only', () => {
    expect(parseIni('a=1\n target = android-35 \nnot a line\n')).toEqual({ a: '1', target: 'android-35' });
    expect(scanAvds()).toEqual([
      { name: 'broken', target: 'android-35' }, { name: 'fake-a', target: 'android-35' }, { name: 'fake-b', target: 'android-36' },
      { name: 'fake-c', target: 'android-35' }, { name: 'odd', target: null },
    ]);
    expect(scanAvds(path.join(T, 'nope'))).toEqual([]);
  });

  it('reads emulator command lines', () => {
    expect(parseEmulatorArgs(['/sdk/emulator/emulator', '-avd', 'cw-test', '-no-window', '-port', '5584'])).toEqual({ avd: 'cw-test', port: 5584 });
    expect(parseEmulatorArgs(['qemu-system-x86_64', '@pixel', '-ports', '5600,5601'])).toEqual({ avd: 'pixel', port: 5600 });
    expect(parseEmulatorArgs(['emulator', '-avd', 'x'])).toEqual({ avd: 'x', port: null });
    expect(parseEmulatorArgs(['emulator', '-list-avds'])).toBeNull();
    expect(parseEmulatorArgs(['emulator', '-avd', '../evil'])).toBeNull();
  });
});

describe('emulator routes', () => {
  let serialA = '';

  it('needs a login', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/android/emulators' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/android/emulators/fake-a/start', headers: { cookie: t.cookie } })).statusCode).toBe(403);
  });

  it('lists the AVDs, none running', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/android/emulators', headers: H() });
    expect(r.json().map((a: { name: string; running: unknown }) => [a.name, a.running])).toEqual([['broken', null], ['fake-a', null], ['fake-b', null], ['fake-c', null], ['odd', null]]);
  });

  it('refuses bad and unknown names, and says plainly when KVM is not usable', async () => {
    const post = (name: string) => app.inject({ method: 'POST', url: `/api/android/emulators/${name}/start`, headers: H() });
    expect((await post('-x')).statusCode).toBe(400);
    expect((await post('..%2Fx')).statusCode).toBe(400);
    expect((await post('linked')).statusCode).toBe(404);
    expect((await post('nope')).statusCode).toBe(404);
    process.env.CODEWORKS_KVM_DEVICE = path.join(T, 'no-kvm');
    try {
      const r = await post('fake-a');
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toBe(kvmMessage());
    } finally { process.env.CODEWORKS_KVM_DEVICE = KVM; }
    expect(emu('fake-a')).toBeNull();
  });

  it('starts headless on the first free even port from 5584, detached, logging into the AVD home', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/android/emulators/fake-a/start', headers: H() });
    expect(r.statusCode, r.body).toBe(200);
    const { serial, log } = r.json();
    expect(serial).toMatch(/^emulator-\d+$/);
    const port = Number(serial.slice(9));
    expect(port).toBeGreaterThanOrEqual(FIRST_PORT);
    expect(port % 2).toBe(0);
    expect(log).toBe(path.join(AVD, 'fake-a.log'));
    serialA = serial;
    const e = await until(() => emu('fake-a'));
    expect(e.args).toEqual(['-avd', 'fake-a', '-no-window', '-no-audio', '-no-boot-anim', '-gpu', 'swiftshader_indirect', '-port', String(port), '-no-snapshot-save']);
    expect(e.env).toEqual({ ANDROID_AVD_HOME: AVD, ANDROID_HOME: SDK, ANDROID_ADB_SERVER_PORT: process.env.CODEWORKS_ADB_PORT });
    expect(fs.readFileSync(log, 'utf8')).toContain('fake emulator for fake-a');
    expect(scanProcesses().map((p) => p.avd)).toContain('fake-a');

    const list = (await app.inject({ method: 'GET', url: '/api/android/emulators', headers: H() })).json();
    expect(list.find((a: { name: string }) => a.name === 'fake-a').running).toBe(serial);
    const again = await app.inject({ method: 'POST', url: '/api/android/emulators/fake-a/start', headers: H() });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toMatch(/already running/);

    // A second AVD gets another port.
    const b = (await app.inject({ method: 'POST', url: '/api/android/emulators/fake-b/start', headers: H() })).json();
    expect(b.serial).not.toBe(serial);
    expect(Number(b.serial.slice(9))).toBeGreaterThan(port);
  });

  it('an emulator that dies at once is reported with the end of its log', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/android/emulators/broken/start', headers: H() });
    expect(r.statusCode).toBe(502);
    expect(r.json().error).toMatch(/did not start: it stopped at once \(exit 1\)\. Log: .*PANIC: Missing emulator engine/);
    expect((await app.inject({ method: 'GET', url: '/api/android/emulators', headers: H() })).json().find((a: { name: string }) => a.name === 'broken').running).toBeNull();
  });

  it('stop: adb emu kill for that AVD’s serial only; then not running', async () => {
    const pid = emu('fake-a').pid;
    const r = await app.inject({ method: 'POST', url: '/api/android/emulators/fake-a/stop', headers: H() });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, serial: serialA });
    expect(r.json().output).toMatch(/killing emulator/);
    expect(calls()).toContainEqual(['-s', serialA, 'emu', 'kill']);
    expect(calls().filter((c) => c.includes('kill'))).toHaveLength(1);
    await until(() => gone(pid));
    const list = (await app.inject({ method: 'GET', url: '/api/android/emulators', headers: H() })).json();
    expect(list.find((a: { name: string }) => a.name === 'fake-a').running).toBeNull();
    expect(list.find((a: { name: string }) => a.name === 'fake-b').running).toMatch(/^emulator-/);
    const again = await app.inject({ method: 'POST', url: '/api/android/emulators/fake-a/stop', headers: H() });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toMatch(/not running/);
  });

  it('an emulator started elsewhere without -port is matched to its adb serial with `emu avd name`', async () => {
    const child = spawn(path.join(SDK, 'emulator', 'emulator'), ['-avd', 'fake-c', '-no-window'], { env: process.env, stdio: 'ignore' });
    extraPids.push(child.pid!);
    await until(() => emu('fake-c'));
    fs.writeFileSync(path.join(FAKE, 'serials.json'), JSON.stringify({ 'emulator-5570': 'fake-c' }));
    fs.writeFileSync(DEVICES, 'emulator-5570\tdevice product:sdk model:sdk_gphone64 device:emu64x transport_id:3\n');
    const list = (await app.inject({ method: 'GET', url: '/api/android/emulators', headers: H() })).json();
    expect(list.find((a: { name: string }) => a.name === 'fake-c').running).toBe('emulator-5570');
    expect(calls()).toContainEqual(['-s', 'emulator-5570', 'emu', 'avd', 'name']);
    // Asked once per serial.
    await app.inject({ method: 'GET', url: '/api/android/emulators', headers: H() });
    expect(calls().filter((c) => c[1] === 'emulator-5570' && c[3] === 'avd')).toHaveLength(1);
    const r = (await app.inject({ method: 'POST', url: '/api/android/emulators/fake-c/stop', headers: H() })).json();
    expect(r).toMatchObject({ ok: true, serial: 'emulator-5570' });
    await until(() => gone(child.pid!));
    fs.writeFileSync(DEVICES, '');
  });

  it('stop falls back to ending the process when its console does not answer yet', async () => {
    const e = new Emulators({ devices: () => [], earlyExitMs: 200 });
    const b = emu('fake-b');
    fs.rmSync(path.join(EMUS, 'fake-b.json')); // the fake adb no longer knows it: `emu kill` fails
    const r = await e.stop('fake-b');
    expect(r.ok).toBe(true);
    expect(r.output).toMatch(/could not connect.*ended the emulator process instead/);
    await until(() => gone(b.pid));
    expect(scanProcesses().map((p) => p.avd)).not.toContain('fake-b');
  });
});
