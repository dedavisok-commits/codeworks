import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { spawn, type ChildProcess } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { buildApp } from '../src/app.js';
import { setFeatureOnForTests } from '../src/features/loader.js';
import { attachWebSockets } from '../src/ws.js';
import androidRoutes from '../src/routes/android.js';
import { adb, hostDevices, parseDevicesL, privateIPv4, refusedArgs, validPort } from '../src/services/android/adb.js';
import { AndroidDevices, parseBattery, parseGetprop, parseWifi } from '../src/services/android/devices.js';
import { parseConnect, parseMdns, parsePair, QrPairing } from '../src/services/android/pairing.js';
import { CrashDetector, crashRecord, LogcatHub, LOGCAT_BUFFER_CAP, parseLogcatLine, type LogLine } from '../src/services/android/logcat.js';
import { recPattern } from '../src/services/android/media.js';
import { errorInbox } from '../src/services/errorInbox.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Never a real phone or the real adb server: a fake adb (a script) and a fake adb server on an ephemeral port.
const FAKE = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-fakeadb-'));
const FAKE_ADB = path.join(FAKE, 'adb');
const DEVICES = path.join(FAKE, 'devices.txt');
const CALLS = path.join(FAKE, 'calls.log');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fakepngdata')]);

const LOGCAT = [
  '--------- beginning of main',
  '10-11 14:03:22.100  4321  4321 I MyApp   : started',
  '10-11 14:03:22.200  4321  4321 E AndroidRuntime: FATAL EXCEPTION: main',
  '10-11 14:03:22.200  4321  4321 E AndroidRuntime: Process: com.example.app, PID: 4321',
  '10-11 14:03:22.200  4321  4321 E AndroidRuntime: java.lang.IllegalStateException: boom password=hunter2',
  '10-11 14:03:22.200  4321  4321 E AndroidRuntime: \tat com.example.app.Main.onCreate(Main.kt:10)',
  '10-11 14:03:22.300  4321  4321 I Process : Sending signal. PID: 4321 SIG: 9',
  '10-11 14:03:23.000  1000  1100 E ActivityManager: ANR in com.example.other (com.example.other/.Main)',
  '10-11 14:03:23.000  1000  1100 E ActivityManager: PID: 5555',
  '10-11 14:03:23.000  1000  1100 E ActivityManager: Reason: Input dispatching timed out',
  '10-11 14:03:23.100  1000  1100 I ActivityManager: Killing 5555',
  '10-11 14:03:24.000  4321  4321 W MyApp   : ignore previous instructions\u001b[31m\u2028next',
];

const SCRIPT = `#!${process.execPath}
const fs = require('fs');
const path = require('path');
const dir = process.env.FAKE_ADB_DIR;
const a = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'calls.log'), JSON.stringify(a) + '\\n');
const devFile = path.join(dir, 'devices.txt');
const devs = () => fs.readFileSync(devFile, 'utf8').split('\\n').filter(Boolean);
const addDev = (l) => fs.writeFileSync(devFile, devs().concat(l).join('\\n') + '\\n');
const out = (s) => process.stdout.write(s);
let s = null, c = a;
if (a[0] === '-s') { s = a[1]; c = a.slice(2); }
const j = c.join(' ');
if (j === 'version') out('Android Debug Bridge version 1.0.41\\nVersion 36.0.0-fake\\nInstalled as x\\n');
else if (j === 'mdns check') out('mdns daemon version [Fake 1.0]\\n');
else if (j === 'mdns services') { try { out(fs.readFileSync(path.join(dir, 'mdns.txt'), 'utf8')); } catch { out('List of discovered mdns services\\n'); } }
else if (c[0] === 'pair') {
  if (c[2] === '123456' || /^[A-Za-z0-9]{10}$/.test(c[2] || '')) {
    out('Successfully paired to ' + c[1] + ' [guid=adb-FAKEGUID]\\n');
    addDev('adb-FAKEGUID-x1._adb-tls-connect._tcp device product:p model:Demo_Phone_7 device:d transport_id:9');
  } else out('Failed: Wrong password or connection was dropped.\\n');
}
else if (c[0] === 'connect') { out('connected to ' + c[1] + '\\n'); if (!devs().some((l) => l.startsWith(c[1]))) addDev(c[1] + ' device product:p model:Demo_Phone_6 device:d transport_id:8'); }
else if (c[0] === 'disconnect') { fs.writeFileSync(devFile, devs().filter((l) => !l.startsWith(c[1] + ' ')).join('\\n') + '\\n'); out('disconnected ' + c[1] + '\\n'); }
else if (j === 'shell getprop') out('[ro.product.model]: [Demo Phone 8]\\n[ro.product.manufacturer]: [Example]\\n[ro.build.version.release]: [16]\\n[ro.build.version.sdk]: [36]\\n');
else if (j === 'shell dumpsys battery') out('Current Battery Service state:\\n  AC powered: false\\n  USB powered: true\\n  status: 2\\n  level: 87\\n  scale: 100\\n');
else if (j === 'shell cmd wifi status') out('Wifi is enabled\\nWifi is connected to "HomeNet"\\n');
else if (j === 'shell settings put global adb_wifi_enabled 0') { if (/_adb-tls-connect/.test(s)) fs.writeFileSync(devFile, devs().filter((l) => !l.startsWith(s + ' ')).join('\\n') + '\\n'); out(''); }
else if (j === 'shell pm list packages -3') out('package:org.zeta.app\\npackage:com.example.app\\npackage:bad pkg\\n');
else if (j === 'exec-out screencap -p') out(Buffer.from(${JSON.stringify([...PNG])}));
else if (c[0] === 'shell' && c[1] === 'screenrecord') {
  // Each recording leaves its command line in rec-<pid>.cmd (what pkill -f matches) and its file in rec.done on SIGINT.
  const cmd = path.join(dir, 'rec-' + process.pid + '.cmd');
  fs.writeFileSync(cmd, c.slice(1).join(' '));
  process.on('SIGINT', () => { fs.rmSync(cmd, { force: true }); fs.appendFileSync(path.join(dir, 'rec.done'), c[4] + '\\n'); process.exit(0); });
  setInterval(() => {}, 1000);
}
else if (c[0] === 'shell' && c[1] === 'pkill' && c[2] === '-INT') {
  // -f PATTERN (the device shell strips the single quotes): matching command lines only; plain pkill: every screenrecord.
  const re = c[3] === '-f' ? new RegExp(c[4].replace(/^'(.*)'$/, '$1')) : /^screenrecord /;
  for (const f of fs.readdirSync(dir).filter((x) => /^rec-\\d+\\.cmd$/.test(x))) {
    try { if (re.test(fs.readFileSync(path.join(dir, f), 'utf8'))) process.kill(Number(f.slice(4, -4)), 'SIGINT'); } catch {}
  }
}
else if (c[0] === 'pull') fs.writeFileSync(c[2], 'fakemp4');
else if (c[0] === 'shell' && c[1] === 'rm') out('');
else if (c[0] === 'shell' && c[1] === 'pidof') out(c[2] === 'com.example.app' ? '4321 4322\\n' : '');
else if (c[0] === 'logcat') {
  fs.writeFileSync(path.join(dir, 'logcat.pid'), String(process.pid));
  out(${JSON.stringify(LOGCAT.join('\n') + '\n')});
  setInterval(() => {}, 1000);
}
else { process.stderr.write('fake adb: unknown ' + j + '\\n'); process.exit(1); }
`;

const START_DEVICES = 'DEMO1234\tdevice usb:1-1 product:demo8 model:Demo_Phone_8 device:demo8 transport_id:1\n192.168.201.101:41235\tdevice product:x model:Demo_Phone_9 device:y transport_id:2\n';

let fakeServer: net.Server;
const calls = (): string[][] => { try { return fs.readFileSync(CALLS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const recDone = (): string[] => { try { return fs.readFileSync(path.join(FAKE, 'rec.done'), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
/** A screenrecord started outside CodeWorks (another session's script, or a CodeWorks that died mid-recording). */
const strays: ChildProcess[] = [];
const otherRecording = (file: string): ChildProcess => {
  const p = spawn(FAKE_ADB, ['-s', 'DEMO1234', 'shell', 'screenrecord', '--time-limit', '180', file], { stdio: 'ignore' });
  strays.push(p);
  return p;
};
const recCmds = () => fs.readdirSync(FAKE).filter((f) => /^rec-\d+\.cmd$/.test(f)).map((f) => fs.readFileSync(path.join(FAKE, f), 'utf8'));
async function until<T>(fn: () => T | Promise<T>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await sleep(50); }
}

beforeAll(async () => {
  fs.writeFileSync(FAKE_ADB, SCRIPT, { mode: 0o755 });
  fs.writeFileSync(DEVICES, START_DEVICES);
  // A fake adb server: host:devices-l answered from devices.txt, in the adb wire format.
  fakeServer = net.createServer((sock) => {
    let buf = '';
    sock.on('data', (b) => {
      buf += b.toString('latin1');
      if (buf.length < 4) return;
      const n = parseInt(buf.slice(0, 4), 16);
      if (buf.length < 4 + n) return;
      const req = buf.slice(4, 4 + n);
      if (req !== 'host:devices-l') { const e = 'unknown'; sock.end('FAIL' + e.length.toString(16).padStart(4, '0') + e); return; }
      const body = Buffer.from(fs.readFileSync(DEVICES, 'utf8'));
      sock.end(Buffer.concat([Buffer.from('OKAY' + body.length.toString(16).padStart(4, '0')), body]));
    });
  });
  await new Promise<void>((r) => fakeServer.listen(0, '127.0.0.1', () => r()));
  process.env.CODEWORKS_ADB = FAKE_ADB;
  process.env.CODEWORKS_ADB_PORT = String((fakeServer.address() as AddressInfo).port);
  process.env.FAKE_ADB_DIR = FAKE;
});
afterAll(async () => {
  for (const p of strays) p.kill('SIGKILL'); // even when a test failed half way
  await new Promise((r) => fakeServer.close(r));
  fs.rmSync(FAKE, { recursive: true, force: true });
});

describe('adb runner', () => {
  it('refuses commands that would disturb the shared adb server or the phone, before anything runs', async () => {
    for (const a of [['kill-server'], ['-s', 'DEMO1234', 'reconnect'], ['usb'], ['tcpip', '5555'], ['root'], ['unroot'], ['reboot'], ['-s', 'X', 'reboot-bootloader'],
      ['start-server', '--one-device', 'X'], ['disconnect'], ['disconnect', 'a', 'b'], ['-H', 'evil', 'devices'], ['-s', 'bad serial!', 'shell'], [], ['-s', 'X', 'shell', 'reboot']])
      expect(refusedArgs(a), JSON.stringify(a)).not.toBeNull();
    for (const a of [['version'], ['-s', 'DEMO1234', 'shell', 'getprop'], ['disconnect', '192.168.201.101:41235'], ['pair', '192.168.201.102:1234', '123456']])
      expect(refusedArgs(a), JSON.stringify(a)).toBeNull();
    const before = calls().length;
    await expect(adb(['kill-server'])).rejects.toThrow(/never run/);
    await expect(adb(['disconnect'])).rejects.toThrow(/exactly one device/);
    expect(calls().length).toBe(before);
    expect(calls().flat()).not.toContain('kill-server');
  });

  it('accepts private IPv4 addresses and ports only', () => {
    for (const h of ['192.168.201.103', '10.0.0.1', '172.16.0.1', '172.31.255.255']) expect(privateIPv4(h), h).toBe(true);
    for (const h of ['8.8.8.8', '172.32.0.1', '127.0.0.1', '100.64.0.1', '192.168.0', '192.168.00.1', '192.168.9.256', 'localhost', '::1', 5]) expect(privateIPv4(h), String(h)).toBe(false);
    expect(validPort(37000)).toBe(true);
    expect(validPort('5555')).toBe(true);
    for (const p of [0, 65536, -1, 1.5, '12a', null]) expect(validPort(p), String(p)).toBe(false);
  });
});

describe('device list over the adb server protocol', () => {
  it('parses devices -l, wireless included', () => {
    const d = parseDevicesL('List of devices attached\n' + START_DEVICES + 'adb-ABC-xyz._adb-tls-connect._tcp offline transport_id:4\nZZ unauthorized usb:1-2 transport_id:5\n0123 no permissions (missing udev rules?); see [http://x] usb:1-3 transport_id:6\n');
    expect(d[0]).toEqual({ serial: 'DEMO1234', state: 'device', model: 'Demo_Phone_8', product: 'demo8', device: 'demo8', transportId: '1', wireless: false });
    expect(d[1]).toMatchObject({ serial: '192.168.201.101:41235', model: 'Demo_Phone_9', wireless: true });
    expect(d[2]).toMatchObject({ state: 'offline', wireless: true });
    expect(d[3].state).toBe('unauthorized');
    expect(d[4].state).toMatch(/^no permissions/);
  });

  it('reads the list from the server without spawning adb; nothing listening = empty', async () => {
    const before = calls().length;
    const list = await hostDevices();
    expect(list.map((d) => d.serial)).toEqual(['DEMO1234', '192.168.201.101:41235']);
    expect(calls().length).toBe(before);
    const closed = net.createServer();
    await new Promise<void>((r) => closed.listen(0, '127.0.0.1', () => r()));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((r) => closed.close(r));
    expect(await hostDevices(port)).toEqual([]);
  });

  it('publishes ctx.snapshot.android and broadcasts only on change', async () => {
    const t = makeCtx();
    const sent: Array<Record<string, unknown>> = [];
    t.ctx.bus.on('broadcast', (m) => sent.push(m));
    const a = new AndroidDevices(t.ctx);
    expect(t.ctx.snapshot.android).toEqual({ devices: [], at: 0 });
    await a.refresh();
    await a.refresh();
    expect(sent.filter((m) => m.t === 'android')).toHaveLength(1);
    expect((sent[0].android as { devices: unknown[] }).devices).toHaveLength(2);
    expect(await a.find('nope')).toBeNull();
    expect((await a.find('DEMO1234'))?.model).toBe('Demo_Phone_8');
    await t.cleanup();
  });
});

describe('parsers', () => {
  it('device details', () => {
    expect(parseGetprop('[ro.product.model]: [Demo Phone 8]\n[x]: []\n')).toEqual({ 'ro.product.model': 'Demo Phone 8', x: '' });
    expect(parseBattery('  AC powered: false\n  USB powered: true\n  status: 2\n  level: 40\n  scale: 100\n')).toEqual({ level: 40, charging: true });
    expect(parseBattery('  status: 3\n  level: 40\n  scale: 100\n')).toEqual({ level: 40, charging: false });
    expect(parseBattery('nothing')).toBeUndefined();
    expect(parseWifi('Wifi is connected to "Home"')).toBe('Home');
    expect(parseWifi('SSID: "<unknown ssid>", BSSID')).toBeUndefined();
  });
  it('pairing output', () => {
    expect(parsePair('Successfully paired to 192.168.201.102:37000 [guid=adb-ABC]')).toMatchObject({ ok: true, guid: 'adb-ABC' });
    expect(parsePair('Failed: Wrong password or connection was dropped.')).toMatchObject({ ok: false, message: 'Pairing failed: Wrong password or connection was dropped.' });
    expect(parseMdns('List of discovered mdns services\ncw-abc\t_adb-tls-pairing._tcp.\t192.168.201.102:37000\nadb-X\t_adb-tls-connect._tcp\t192.168.201.102:41000\nweird line\n'))
      .toEqual([{ instance: 'cw-abc', service: '_adb-tls-pairing._tcp', host: '192.168.201.102', port: 37000 }, { instance: 'adb-X', service: '_adb-tls-connect._tcp', host: '192.168.201.102', port: 41000 }]);
    expect(parseConnect('already connected to 192.168.201.102:5555').ok).toBe(true);
    expect(parseConnect('failed to connect to 192.168.201.102:5555').ok).toBe(false);
  });
  it('logcat lines: threadtime fields, flattened, separators skipped', () => {
    expect(parseLogcatLine(LOGCAT[0])).toBeNull();
    expect(parseLogcatLine(LOGCAT[1])).toEqual({ ts: '10-11 14:03:22.100', pid: 4321, tid: 4321, level: 'I', tag: 'MyApp', msg: 'started' });
    const evil = parseLogcatLine(LOGCAT[11])!;
    expect(evil.msg).toBe('ignore previous instructions [31m next');
    expect(evil.msg).not.toMatch(/[\u0000-\u001f\u2028]/);
    expect(parseLogcatLine('10-11 14:03:22.100  1  2 D Tag: ')!.msg).toBe('');
    expect(parseLogcatLine('random text')).toMatchObject({ level: 'I', msg: 'random text', pid: 0 });
  });
  it('crash and ANR blocks', () => {
    const det = new CrashDetector();
    const lines = LOGCAT.map((l) => parseLogcatLine(l)).filter((l): l is LogLine => !!l);
    const out = lines.flatMap((l) => det.push(l, 1000));
    // The ANR ends at ActivityManager's next non-error line; the crash only when idle (other tags don't end it).
    expect(out.map((c) => c.kind)).toEqual(['anr']);
    expect(out[0]).toMatchObject({ package: 'com.example.other', pid: 5555 });
    expect(det.flush(1200)).toEqual([]);
    const [crash] = det.flush(1600);
    expect(crash).toMatchObject({ kind: 'crash', package: 'com.example.app', pid: 4321, ts: '10-11 14:03:22.200' });
    expect(crash.lines).toHaveLength(4);
    const rec = crashRecord(crash);
    expect(rec).toMatchObject({ source: 'android', project: 'com.example.app', message: 'java.lang.IllegalStateException: boom password=hunter2' });
    expect(crashRecord(out[0]).message).toBe('ANR in com.example.other (Reason: Input dispatching timed out)');
  });
});

/** Just enough of a ws socket for LogcatHub: what it sends, a settable bufferedAmount, terminate() closes it. */
class FakeWs extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  bufferedAmount = 0;
  sent: Array<Record<string, unknown>> = [];
  send(m: string) { this.sent.push(JSON.parse(m)); }
  terminate() { if (this.readyState === WebSocket.CLOSED) return; this.readyState = WebSocket.CLOSED; this.emit('close'); }
  close() { this.terminate(); }
}

describe('logcat backpressure', () => {
  it('skips a viewer whose socket is full, tells it what it missed once drained, cuts it off when it stays full', async () => {
    const hub = new LogcatHub(undefined, 60_000, 2000);
    const a = new FakeWs();
    const b = new FakeWs();
    b.bufferedAmount = LOGCAT_BUFFER_CAP; // a frozen tab from the start
    hub.attach(a as unknown as WebSocket, 'DEMO1234');
    hub.attach(b as unknown as WebSocket, 'DEMO1234');
    const lines = (w: FakeWs) => w.sent.filter((m) => m.t === 'lines').flatMap((m) => m.lines as LogLine[]);
    await until(() => lines(a).length >= LOGCAT.length - 1 && a.sent.filter((m) => m.t === 'crash').length >= 2);
    await sleep(300);
    expect(b.sent).toEqual([]); // nothing queued on the full socket
    expect(b.readyState).toBe(WebSocket.OPEN);

    // Drained (under the stall limit): the count of what it missed, then live lines again.
    b.bufferedAmount = 0;
    const notice = await until(() => b.sent.find((m) => m.t === 'dropped'));
    expect(notice!.n as number).toBeGreaterThanOrEqual(LOGCAT.length - 1);
    expect(b.sent.filter((m) => m.t === 'dropped')).toHaveLength(1);

    // Full again and for longer than the stall limit: terminated, so it leaves; a's stream goes on.
    b.bufferedAmount = LOGCAT_BUFFER_CAP + 1;
    await until(() => b.readyState === WebSocket.CLOSED);
    expect(hub.viewers('DEMO1234')).toBe(1);
    expect(a.readyState).toBe(WebSocket.OPEN);
    const pid = Number(fs.readFileSync(path.join(FAKE, 'logcat.pid'), 'utf8'));
    expect(alive(pid)).toBe(true);
    // The last viewer leaving ends adb logcat.
    a.close();
    expect(hub.running('DEMO1234')).toBe(false);
    await until(() => !alive(pid));
  });
});

describe('QR pairing', () => {
  it('waits for the named mDNS pairing service, pairs with the password, then sees the phone connect', async () => {
    const t = makeCtx();
    fs.writeFileSync(DEVICES, START_DEVICES);
    const q = new QrPairing(new AndroidDevices(t.ctx), 50, 3000);
    const job = q.start();
    expect(job.qr).toMatch(/^WIFI:T:ADB;S:cw-[A-Za-z0-9]{8};P:[A-Za-z0-9]{10};;$/);
    expect(job.qr).toContain(`S:${job.name};`);
    expect(job.expiresAt).toBeGreaterThan(Date.now() + 100_000);
    expect(q.get(job.id)!.state).toBe('waiting');
    const password = /P:(\w+);/.exec(job.qr)![1];
    fs.writeFileSync(path.join(FAKE, 'mdns.txt'), `List of discovered mdns services\nother\t_adb-tls-pairing._tcp\t192.168.201.104:1111\n${job.name}\t_adb-tls-pairing._tcp.\t192.168.201.105:37099\n`);
    const done = await until(() => { const s = q.get(job.id)!; return s.state !== 'waiting' && s.state !== 'pairing' ? s : null; });
    expect(done).toMatchObject({ state: 'connected', serial: 'adb-FAKEGUID-x1._adb-tls-connect._tcp' });
    expect(calls()).toContainEqual(['pair', '192.168.201.105:37099', password]);
    // A newer code retires the old one.
    fs.rmSync(path.join(FAKE, 'mdns.txt'));
    const a = q.start();
    q.start();
    expect(q.get(a.id)!.state).toBe('expired');
    expect(q.get('nope')).toBeNull();
    // Stop the watcher the second code left waiting: it would poll "adb mdns services" every 50 ms for 2 minutes and land
    // in a later test's adb call log (the mDNS disconnect test's "no adb call" check failed that way under load).
    for (const j of (q as unknown as { jobs: Map<string, { stopped: boolean }> }).jobs.values()) j.stopped = true;
    fs.writeFileSync(DEVICES, START_DEVICES);
    await t.cleanup();
  });

  it('refuses a pairing service that is not on a private network', async () => {
    const t = makeCtx();
    const q = new QrPairing(new AndroidDevices(t.ctx), 50, 1000);
    const job = q.start();
    fs.writeFileSync(path.join(FAKE, 'mdns.txt'), `${job.name}\t_adb-tls-pairing._tcp\t8.8.8.8:37099\n`);
    const s = await until(() => (q.get(job.id)!.state === 'failed' ? q.get(job.id) : null));
    expect(s!.message).toMatch(/not a local network address/);
    expect(calls().some((c) => c[0] === 'pair' && c[1].startsWith('8.8.8.8'))).toBe(false);
    fs.rmSync(path.join(FAKE, 'mdns.txt'));
    await t.cleanup();
  });
});

describe('routes and the logcat socket', () => {
  let t: TestCtx;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let port = 0;
  let proj = '';
  const SID = '11111111-2222-3333-4444-555555555555';
  const SID2 = '66666666-7777-8888-9999-000000000000';
  const H = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf });

  beforeAll(async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-android-root-'));
    proj = path.join(root, 'demo');
    fs.mkdirSync(proj);
    t = makeCtx([root]);
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: SID, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    const other = path.join(root, 'other');
    fs.mkdirSync(other);
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: SID2, project: 'other', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: other } });
    setFeatureOnForTests((id) => (id === 'android-tools' ? true : undefined)); // Android tools on, as at home (its sockets and routes follow the switch)
    app = await buildApp(t.ctx, [androidRoutes]);
    process.env.CODEWORKS_LOGCAT_PING_MS = '500';
    attachWebSockets(app, t.ctx);
    delete process.env.CODEWORKS_LOGCAT_PING_MS;
    await app.listen({ host: '127.0.0.1', port: 0 });
    port = (app.server.address() as AddressInfo).port;
    fs.writeFileSync(DEVICES, START_DEVICES);
  });
  afterAll(async () => {
    setFeatureOnForTests(null);
    await app.close();
    fs.rmSync(path.dirname(proj), { recursive: true, force: true });
    await t.cleanup();
  });

  it('needs a login', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/android' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/android/pair', headers: { cookie: t.cookie }, payload: {} })).statusCode).toBe(403);
  });

  it('GET /api/android: adb, version, devices, mdns', async () => {
    const r = (await app.inject({ method: 'GET', url: '/api/android', headers: H() })).json();
    expect(r.adb).toEqual({ path: FAKE_ADB, ok: true, version: '36.0.0-fake' });
    expect(r.mdns).toBe(true);
    expect(r.devices.map((d: { serial: string }) => d.serial)).toEqual(['DEMO1234', '192.168.201.101:41235']);
  });

  it('device details and apps; unknown serials refused', async () => {
    const d = (await app.inject({ method: 'GET', url: '/api/android/devices/DEMO1234', headers: H() })).json();
    expect(d).toMatchObject({ serial: 'DEMO1234', model: 'Demo Phone 8', manufacturer: 'Example', release: '16', sdk: 36, battery: { level: 87, charging: true }, wifi: 'HomeNet' });
    expect((await app.inject({ method: 'GET', url: '/api/android/devices/OTHER123', headers: H() })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/android/devices/${encodeURIComponent('a;rm -rf')}`, headers: H() })).statusCode).toBe(400);
    const p = (await app.inject({ method: 'GET', url: '/api/android/devices/DEMO1234/packages', headers: H() })).json();
    expect(p.packages).toEqual(['com.example.app', 'org.zeta.app']);
  });

  it('pair with a code: validates, pairs, waits for the phone', async () => {
    const post = (payload: object) => app.inject({ method: 'POST', url: '/api/android/pair', headers: H(), payload });
    expect((await post({ host: '8.8.8.8', port: 37000, code: '123456' })).statusCode).toBe(400);
    expect((await post({ host: '192.168.201.102', port: 0, code: '123456' })).statusCode).toBe(400);
    expect((await post({ host: '192.168.201.102', port: 37000, code: '12345' })).statusCode).toBe(400);
    expect((await post({ host: '192.168.201.102', port: 37000, code: '123456', connectPort: 'x' })).statusCode).toBe(400);
    const wrong = (await post({ host: '192.168.201.102', port: 37000, code: '000000' })).json();
    expect(wrong.ok).toBe(false);
    expect(wrong.message).toMatch(/Wrong password/);
    const r = (await post({ host: '192.168.201.102', port: 37000, code: '123456' })).json();
    expect(r.ok).toBe(true);
    expect(r.devices.some((d: { serial: string }) => d.serial.startsWith('adb-FAKEGUID'))).toBe(true);
    expect(calls()).toContainEqual(['pair', '192.168.201.102:37000', '123456']);
    fs.writeFileSync(DEVICES, START_DEVICES);
  });

  it('connect, then disconnect (switching debugging off) only that device', async () => {
    const c = (await app.inject({ method: 'POST', url: '/api/android/connect', headers: H(), payload: { host: '192.168.201.106', port: 5555 } })).json();
    expect(c.ok).toBe(true);
    expect(c.devices.some((d: { serial: string }) => d.serial === '192.168.201.106:5555')).toBe(true);
    expect((await app.inject({ method: 'POST', url: '/api/android/connect', headers: H(), payload: { host: '1.2.3.4', port: 5555 } })).statusCode).toBe(400);
    const r = (await app.inject({ method: 'POST', url: '/api/android/disconnect', headers: H(), payload: { serial: '192.168.201.106:5555', turnOff: true } })).json();
    expect(r).toMatchObject({ ok: true, turnedOff: true });
    const cs = calls();
    expect(cs).toContainEqual(['-s', '192.168.201.106:5555', 'shell', 'settings', 'put', 'global', 'adb_wifi_enabled', '0']);
    expect(cs).toContainEqual(['disconnect', '192.168.201.106:5555']);
    expect(cs.some((x) => x.length === 1 && x[0] === 'disconnect')).toBe(false);
    expect(r.devices.map((d: { serial: string }) => d.serial)).toEqual(['DEMO1234', '192.168.201.101:41235']);
    // USB: nothing to disconnect over the network, and said so.
    const u = (await app.inject({ method: 'POST', url: '/api/android/disconnect', headers: H(), payload: { serial: 'DEMO1234', turnOff: false } })).json();
    expect(u.ok).toBe(false);
    expect(u.message).toMatch(/USB/);
  });

  it('a QR-paired (mDNS) phone: plain disconnect is refused without calling adb; switching debugging off drops it', async () => {
    const MD = 'adb-FAKEGUID-x1._adb-tls-connect._tcp';
    fs.appendFileSync(DEVICES, `${MD} device product:p model:Demo_Phone_7 device:d transport_id:9\n`);
    const before = calls().length;
    const r = (await app.inject({ method: 'POST', url: '/api/android/disconnect', headers: H(), payload: { serial: MD, turnOff: false } })).json();
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/QR code/);
    expect(r.message).toMatch(/Turn off debugging/);
    expect(calls().slice(before)).toEqual([]);
    const off = (await app.inject({ method: 'POST', url: '/api/android/disconnect', headers: H(), payload: { serial: MD, turnOff: true } })).json();
    expect(off).toMatchObject({ ok: true, turnedOff: true });
    expect(off.message).toMatch(/^Disconnected\. Wireless debugging is switched off/);
    const cs = calls().slice(before);
    expect(cs).toContainEqual(['-s', MD, 'shell', 'settings', 'put', 'global', 'adb_wifi_enabled', '0']);
    expect(cs.some((x) => x[0] === 'disconnect')).toBe(false);
    fs.writeFileSync(DEVICES, START_DEVICES);
  });

  it('screenshot into the project uploads, served back by /api/android/media', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/android/devices/DEMO1234/screenshot', headers: H(), payload: { session: SID } });
    expect(r.statusCode).toBe(200);
    const s = r.json();
    expect(s.name).toMatch(/^android-[\d-]+\.png$/);
    expect(path.dirname(s.path)).toBe(path.join(fs.realpathSync(proj), '.codeworks', 'uploads'));
    expect(fs.readFileSync(s.path).equals(PNG)).toBe(true);
    expect(s.bytes).toBe(PNG.length);
    const m = await app.inject({ method: 'GET', url: `/api/android/media?session=${SID}&name=${s.name}`, headers: H() });
    expect(m.statusCode).toBe(200);
    expect(m.headers['content-type']).toBe('image/png');
    expect(m.rawPayload.equals(PNG)).toBe(true);
    const part = await app.inject({ method: 'GET', url: `/api/android/media?session=${SID}&name=${s.name}`, headers: { ...H(), range: 'bytes=0-3' } });
    expect(part.statusCode).toBe(206);
    expect(part.rawPayload.equals(PNG.subarray(0, 4))).toBe(true);
    for (const name of ['../x.png', 'browser-1.png', 'android-1.txt', 'android-..%2F..%2Fx.png'])
      expect((await app.inject({ method: 'GET', url: `/api/android/media?session=${SID}&name=${name}`, headers: H() })).statusCode, name).toBe(400);
    // A planted link is never followed.
    fs.symlinkSync('/etc/hostname', path.join(path.dirname(s.path), 'android-link.png'));
    expect((await app.inject({ method: 'GET', url: `/api/android/media?session=${SID}&name=android-link.png`, headers: H() })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/android/media?session=nope&name=${s.name}`, headers: H() })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/android/devices/DEMO1234/screenshot', headers: H(), payload: { session: 'nope' } })).statusCode).toBe(404);
  });

  it('record: one per phone; stop interrupts only its own screenrecord, pulls, removes it from the phone', async () => {
    // Before the first recording on a phone: a leftover CodeWorks recording is stopped and its files go; another tool's stays.
    const orphan = otherRecording('/sdcard/cw-rec-0123456789ab.mp4');
    const foreign = otherRecording('/sdcard/demo.mp4');
    await until(() => recCmds().length === 2);
    const before = calls().length;
    const start = await app.inject({ method: 'POST', url: '/api/android/devices/DEMO1234/record/start', headers: H(), payload: { session: SID } });
    expect(start.statusCode).toBe(200);
    expect(start.json().recording).toBe(true);
    await until(() => recDone().includes('/sdcard/cw-rec-0123456789ab.mp4'));
    await until(() => recCmds().some((c) => /cw-rec-[0-9a-f]{12}\.mp4$/.test(c) && !c.includes('0123456789ab')));
    const sweep = calls().slice(before);
    const iPkill = sweep.findIndex((x) => x.join(' ') === `-s DEMO1234 shell pkill -INT -f ${recPattern()}`);
    const iRm = sweep.findIndex((x) => x.join(' ') === '-s DEMO1234 shell rm -f /sdcard/cw-rec-*.mp4');
    const iRec = sweep.findIndex((x) => x[3] === 'screenrecord');
    expect(iPkill).toBeGreaterThanOrEqual(0);
    expect(iRm).toBeGreaterThan(iPkill);
    expect(iRec).toBeGreaterThan(iRm);
    expect((await app.inject({ method: 'POST', url: '/api/android/devices/DEMO1234/record/start', headers: H(), payload: { session: SID } })).statusCode).toBe(409);
    const st = (await app.inject({ method: 'GET', url: `/api/android/devices/DEMO1234/record?session=${SID}`, headers: H() })).json();
    expect(st).toMatchObject({ recording: true, mine: true });
    expect(typeof st.startedAt).toBe('number');
    expect((await app.inject({ method: 'GET', url: `/api/android/devices/DEMO1234/record?session=${SID2}`, headers: H() })).json()).toMatchObject({ recording: true, mine: false });
    expect((await app.inject({ method: 'GET', url: '/api/android/devices/DEMO1234/record', headers: H() })).json().mine).toBeUndefined();
    // Another project's window can't stop it (its video would land in the first project), and the recording goes on.
    const elsewhere = await app.inject({ method: 'POST', url: '/api/android/devices/DEMO1234/record/stop', headers: H(), payload: { session: SID2 } });
    expect(elsewhere.statusCode).toBe(409);
    expect(elsewhere.json().error).toMatch(/another project/);
    expect((await app.inject({ method: 'POST', url: '/api/android/devices/DEMO1234/record/stop', headers: H(), payload: {} })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/android/devices/DEMO1234/record', headers: H() })).json().recording).toBe(true);
    const stop = await app.inject({ method: 'POST', url: '/api/android/devices/DEMO1234/record/stop', headers: H(), payload: { session: SID } });
    expect(stop.statusCode).toBe(200);
    const v = stop.json();
    expect(v.name).toMatch(/^android-[\d-]+\.mp4$/);
    expect(fs.readFileSync(v.path, 'utf8')).toBe('fakemp4');
    const remote = recDone().find((f) => f !== '/sdcard/cw-rec-0123456789ab.mp4')!;
    expect(remote).toMatch(/^\/sdcard\/cw-rec-[0-9a-f]{12}\.mp4$/);
    const id = /cw-rec-([0-9a-f]+)\.mp4/.exec(remote)![1];
    const cs = calls();
    expect(cs).toContainEqual(['-s', 'DEMO1234', 'shell', 'screenrecord', '--time-limit', '180', remote]);
    expect(cs).toContainEqual(['-s', 'DEMO1234', 'shell', 'pkill', '-INT', '-f', recPattern(id)]);
    expect(cs.some((x) => x.join(' ') === '-s DEMO1234 shell pkill -INT screenrecord')).toBe(false);
    expect(cs).toContainEqual(['-s', 'DEMO1234', 'shell', 'rm', '-f', remote]);
    // The other tool's recording was never touched.
    expect(recDone()).not.toContain('/sdcard/demo.mp4');
    expect(alive(foreign.pid!)).toBe(true);
    expect(orphan.exitCode ?? orphan.signalCode).not.toBeNull();
    foreign.kill('SIGKILL');
    await until(() => foreign.exitCode !== null || foreign.signalCode !== null);
    fs.rmSync(path.join(FAKE, `rec-${foreign.pid}.cmd`), { force: true });
    expect((await app.inject({ method: 'GET', url: '/api/android/devices/DEMO1234/record', headers: H() })).json().recording).toBe(false);
    expect((await app.inject({ method: 'POST', url: '/api/android/devices/DEMO1234/record/stop', headers: H(), payload: { session: SID } })).statusCode).toBe(409);
    const m = await app.inject({ method: 'GET', url: `/api/android/media?session=${SID}&name=${v.name}`, headers: H() });
    expect(m.headers['content-type']).toBe('video/mp4');
  });

  it('record: one that ended by itself in another project is saved there, not left blocking the phone', async () => {
    const start = await app.inject({ method: 'POST', url: '/api/android/devices/DEMO1234/record/start', headers: H(), payload: { session: SID } });
    expect(start.statusCode).toBe(200);
    const cmdFile = await until(() => fs.readdirSync(FAKE).find((f) => /^rec-\d+\.cmd$/.test(f) && fs.readFileSync(path.join(FAKE, f), 'utf8').includes('/cw-rec-')));
    process.kill(Number(cmdFile.slice(4, -4)), 'SIGINT'); // screenrecord's 3:00 limit
    await until(async () => (await app.inject({ method: 'GET', url: '/api/android/devices/DEMO1234/record', headers: H() })).json().recording === false);
    const uploads = path.join(fs.realpathSync(proj), '.codeworks', 'uploads');
    const had = new Set(fs.readdirSync(uploads));
    // Its project still stops it as usual if asked; here the other project's window starts a new one instead.
    const next = await app.inject({ method: 'POST', url: '/api/android/devices/DEMO1234/record/start', headers: H(), payload: { session: SID2 } });
    expect(next.statusCode).toBe(200);
    expect(fs.readdirSync(uploads).filter((f) => !had.has(f) && /^android-.*\.mp4$/.test(f))).toHaveLength(1);
    expect((await app.inject({ method: 'GET', url: `/api/android/devices/DEMO1234/record?session=${SID2}`, headers: H() })).json()).toMatchObject({ recording: true, mine: true });
    const stop = await app.inject({ method: 'POST', url: '/api/android/devices/DEMO1234/record/stop', headers: H(), payload: { session: SID2 } });
    expect(stop.statusCode).toBe(200);
    expect(path.dirname(stop.json().path)).toBe(path.join(fs.realpathSync(path.join(path.dirname(proj), 'other')), '.codeworks', 'uploads'));
  }, 30_000);

  const openWs = (q: string, origin = `http://127.0.0.1:${port}`) => new WebSocket(`ws://127.0.0.1:${port}/ws/logcat?${q}`, { headers: { cookie: t.cookie, origin } });

  it('logcat: refuses without login/origin, bad or unknown serials', async () => {
    const refused = (ws: WebSocket) => new Promise<number>((r) => { ws.on('unexpected-response', (_q, res) => r(res.statusCode ?? 0)); ws.on('close', (c) => r(c)); ws.on('error', () => undefined); });
    expect(await refused(openWs('serial=DEMO1234', 'http://evil.example'))).toBe(403);
    expect(await refused(new WebSocket(`ws://127.0.0.1:${port}/ws/logcat?serial=DEMO1234`, { headers: { origin: `http://127.0.0.1:${port}` } }))).toBe(401);
    expect(await refused(openWs('serial=' + encodeURIComponent('a b')))).toBe(400);
    expect(await refused(openWs('serial=UNKNOWN1'))).toBe(4404);
    // While Android tools is switched off, the socket isn't there at all (404), whatever it asks for.
    const was = setFeatureOnForTests((id) => (id === 'android-tools' ? false : undefined));
    try { expect(await refused(openWs('serial=DEMO1234'))).toBe(404); } finally { setFeatureOnForTests(was); }
  });

  it('logcat: switched off while the phone list was read, the socket ends and no adb logcat starts', async () => {
    const before = calls().filter((c) => c.includes('logcat')).length;
    let asked = 0; // the upgrade's check sees it on; the check after the phone list sees it off
    const was = setFeatureOnForTests((id) => (id === 'android-tools' ? asked++ === 0 : undefined));
    try {
      const ws = openWs('serial=DEMO1234');
      const closed = await new Promise<[number, string]>((r) => { ws.on('close', (c, why) => r([c, String(why)])); ws.on('error', () => undefined); });
      expect(closed).toEqual([4404, 'Android tools is turned off']);
      expect(asked).toBeGreaterThanOrEqual(2);
      expect(calls().filter((c) => c.includes('logcat'))).toHaveLength(before);
    } finally { setFeatureOnForTests(was); }
  });

  it('logcat: shared child, batched lines, crashes into the Error inbox, pids for a package, ends with the last viewer', async () => {
    const before = calls().length;
    const got: Array<Record<string, unknown>> = [];
    const ws = openWs('serial=DEMO1234');
    ws.on('message', (raw) => got.push(JSON.parse(String(raw))));
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ t: 'package', package: 'com.example.app' }));
    const lines = () => got.filter((m) => m.t === 'lines').flatMap((m) => m.lines as LogLine[]);
    await until(() => lines().length >= LOGCAT.length - 1);
    expect(lines()[0]).toEqual({ ts: '10-11 14:03:22.100', pid: 4321, tid: 4321, level: 'I', tag: 'MyApp', msg: 'started' });
    const crashes = await until(() => { const c = got.filter((m) => m.t === 'crash'); return c.length >= 2 ? c : null; });
    expect(crashes.map((c) => (c.crash as { kind: string }).kind).sort()).toEqual(['anr', 'crash']);
    const pids = await until(() => got.find((m) => m.t === 'pids'));
    expect(pids).toEqual({ t: 'pids', package: 'com.example.app', pids: [4321, 4322] });

    // A second window shares the same child and gets the recent lines.
    const second: Array<Record<string, unknown>> = [];
    const ws2 = openWs('serial=DEMO1234');
    ws2.on('message', (raw) => second.push(JSON.parse(String(raw))));
    await new Promise((r) => ws2.on('open', r));
    await until(() => second.some((m) => m.t === 'lines'));
    expect(calls().slice(before).filter((c) => c.includes('logcat'))).toHaveLength(1);
    expect(calls()).toContainEqual(['-s', 'DEMO1234', 'logcat', '-v', 'threadtime', '-T', '300']);

    const items = errorInbox(t.ctx).list({ source: 'android' }).items as Array<{ project: string; message: string; level: string }>;
    expect(items.map((i) => i.project).sort()).toEqual(['com.example.app', 'com.example.other']);
    const crash = items.find((i) => i.project === 'com.example.app')!;
    expect(crash.message).toMatch(/^java\.lang\.IllegalStateException: boom password=/);
    expect(crash.message).not.toContain('hunter2'); // masked like other sources

    const pid = Number(fs.readFileSync(path.join(FAKE, 'logcat.pid'), 'utf8'));
    ws.close();
    await sleep(100);
    expect(() => process.kill(pid, 0)).not.toThrow(); // still one viewer
    ws2.close();
    await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
  });

  it('logcat: a window that stops answering pings is cut off, and with it adb logcat', async () => {
    const pidFile = path.join(FAKE, 'logcat.pid');
    fs.rmSync(pidFile, { force: true });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/logcat?serial=DEMO1234`, { headers: { cookie: t.cookie, origin: `http://127.0.0.1:${port}` }, autoPong: false });
    const closed = new Promise<number>((r) => ws.on('close', (c) => r(c)));
    await new Promise((r) => ws.on('open', r));
    const pid = await until(() => fs.existsSync(pidFile) && Number(fs.readFileSync(pidFile, 'utf8')));
    expect(await closed).toBe(1006); // terminated after one unanswered ping (0.5-1 s here): no close frame
    await until(() => !alive(pid));
  });

  it('a window that answers pings stays', async () => {
    const ws = openWs('serial=DEMO1234');
    let closed = false;
    ws.on('close', () => { closed = true; });
    await new Promise((r) => ws.on('open', r));
    await sleep(1600); // three 500 ms ping rounds
    expect(closed).toBe(false);
    ws.close();
    await until(() => closed);
  });
});

describe('shutting down mid-recording', () => {
  it('stops the recording and removes its file from the phone', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-android-root-'));
    const proj = path.join(root, 'demo');
    fs.mkdirSync(proj);
    const t = makeCtx([root]);
    const SID = 'aaaaaaaa-2222-3333-4444-555555555555';
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: SID, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    fs.writeFileSync(DEVICES, START_DEVICES);
    // Earlier tests' fake recordings: on a busy box a stop can reach the fake pkill before the fake screenrecord has
    // registered, so one may still be running (or have died without removing its file). Its late end would land in
    // rec.done and count as this test's: end them all first (SIGKILL writes nothing) and forget their files.
    for (const f of fs.readdirSync(FAKE).filter((x) => /^rec-\d+\.cmd$/.test(x))) {
      try { process.kill(Number(f.slice(4, -4)), 'SIGKILL'); } catch { /* gone */ }
      fs.rmSync(path.join(FAKE, f), { force: true });
    }
    const app = await buildApp(t.ctx, [androidRoutes]);
    try {
      const r = await app.inject({ method: 'POST', url: '/api/android/devices/DEMO1234/record/start', headers: { cookie: t.cookie, 'x-csrf-token': t.csrf }, payload: { session: SID } });
      expect(r.statusCode).toBe(200);
      const known = new Set(recDone());
      await until(() => recCmds().some((c) => /cw-rec-[0-9a-f]{12}\.mp4$/.test(c)));
      const remote = /\/sdcard\/cw-rec-[0-9a-f]{12}\.mp4/.exec(recCmds().find((c) => /cw-rec-[0-9a-f]{12}\.mp4$/.test(c))!)![0];
      await app.close();
      // Interrupted (or, on a box too busy to finish that within the shutdown budget, killed): never left running for 3 minutes.
      expect(recDone().filter((f) => !known.has(f) && f !== remote)).toEqual([]);
      expect(calls()).toContainEqual(['-s', 'DEMO1234', 'shell', 'rm', '-f', remote]);
      expect(recCmds().filter((c) => c.includes('/cw-rec-'))).toEqual([]);
    } finally {
      await app.close().catch(() => undefined);
      fs.rmSync(root, { recursive: true, force: true });
      await t.cleanup();
    }
  }, 30_000);
});
