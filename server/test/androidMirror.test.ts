import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { buildApp } from '../src/app.js';
import { setFeatureOnForTests } from '../src/features/loader.js';
import { attachWebSockets, heartbeat } from '../src/ws.js';
import {
  annexBNals, cleanText, configSize, controlFromViewer, DEVICE_JAR, encodeKey, encodeScroll, encodeText, encodeTouch,
  MAX_PACKET, MIRROR_BUFFER_CAP, MirrorError, MirrorHub, mirrorHub, PacketParser, RESET_VIDEO, randomScid, serverArgs,
  spsSize, startScrcpy, type MirrorLink, type MirrorStarter,
} from '../src/services/android/mirror.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Never a real phone, emulator or adb server: fake links, a fake adb (a script) and a fake scrcpy server on a port.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | Promise<T>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await sleep(20); }
}
const hex = (h: string) => Buffer.from(h.replace(/\s+/g, ''), 'hex');

/** SPS NAL units from x264 (1278x574 is 1280x576 cropped by 2 on the right and bottom). */
const SPS_576x1280 = hex('6764001facd940900a1b011000000300100000030020f183196000');
const SPS_1278x574 = hex('6764001facd94050049eab011000000300100000030020f183196000');
const SPS_720x1600_BASELINE = hex('6742c020d900b40c9b011000000300100000030020f183248000');
const PPS = hex('68ebe3cb22c0');
const config = (sps: Buffer) => Buffer.concat([hex('00000001'), sps, hex('00000001'), PPS]);

/** One packet as scrcpy sends it: 8-byte pts with the config/key bits, 4-byte length, payload. */
function packet(o: { config?: boolean; key?: boolean; pts?: bigint; payload: Buffer }): Buffer {
  const h = Buffer.alloc(12);
  let v = o.config ? 1n << 63n : (o.pts ?? 0n);
  if (o.key) v |= 1n << 62n;
  h.writeBigUInt64BE(v, 0);
  h.writeUInt32BE(o.payload.length, 8);
  return Buffer.concat([h, o.payload]);
}

describe('video packets', () => {
  it('header flags, pts, and the frame the viewers get', () => {
    const p = new PacketParser();
    const out = p.push(Buffer.concat([
      packet({ config: true, payload: config(SPS_576x1280) }),
      packet({ key: true, pts: 123456n, payload: Buffer.from('KEYFRAME') }),
      packet({ pts: 123500n, payload: Buffer.from('delta') }),
    ]));
    expect(out.map((x) => [x.config, x.key, x.pts])).toEqual([[true, false, 0n], [false, true, 123456n], [false, false, 123500n]]);
    expect(out[1].frame[0]).toBe(2);
    expect(out[1].frame.readBigUInt64BE(1)).toBe(123456n);
    expect(out[1].frame.subarray(9).toString()).toBe('KEYFRAME');
    expect(out[0].frame[0]).toBe(1);
    expect(out[0].frame.subarray(9)).toEqual(config(SPS_576x1280));
    expect(out[2].frame).toEqual(Buffer.concat([Buffer.from([0]), hex('000000000001e26c'), Buffer.from('delta')]));
  });

  it('split anywhere (byte by byte) and merged chunks give the same packets', () => {
    const stream = Buffer.concat([
      packet({ config: true, payload: config(SPS_576x1280) }),
      packet({ key: true, pts: 1n, payload: crypto.randomBytes(70_000) }),
      packet({ pts: 2n, payload: Buffer.alloc(0) }),
      packet({ pts: 3n, payload: Buffer.from('x') }),
    ]);
    const whole = new PacketParser().push(stream);
    expect(whole).toHaveLength(4);
    const p = new PacketParser();
    const bytewise = [];
    for (let i = 0; i < stream.length; i++) bytewise.push(...p.push(stream.subarray(i, i + 1)));
    expect(bytewise.map((x) => x.frame)).toEqual(whole.map((x) => x.frame));
    const q = new PacketParser();
    const odd = [...q.push(stream.subarray(0, 5)), ...q.push(stream.subarray(5, 40_013)), ...q.push(stream.subarray(40_013))];
    expect(odd.map((x) => x.frame)).toEqual(whole.map((x) => x.frame));
    expect(whole[2].frame.length).toBe(9);
  });

  it('refuses an absurd packet length', () => {
    const h = Buffer.alloc(12);
    h.writeUInt32BE(MAX_PACKET + 1, 8);
    expect(() => new PacketParser().push(h)).toThrow(MirrorError);
  });

  it('the picture size from the SPS (high and baseline profiles, cropping)', () => {
    expect(spsSize(SPS_576x1280)).toEqual({ width: 576, height: 1280 });
    expect(spsSize(SPS_1278x574)).toEqual({ width: 1278, height: 574 });
    expect(spsSize(SPS_720x1600_BASELINE)).toEqual({ width: 720, height: 1600 });
    expect(spsSize(PPS)).toBeNull();
    expect(spsSize(SPS_576x1280.subarray(0, 4))).toBeNull(); // cut short
    expect(annexBNals(config(SPS_576x1280)).map((n) => n[0] & 0x1f)).toEqual([7, 8]);
    expect(configSize(config(SPS_1278x574))).toEqual({ width: 1278, height: 574 });
    expect(configSize(Buffer.from('nothing'))).toBeNull();
  });
});

describe('control messages (exact bytes)', () => {
  it('touch: mouse pointer -1, position with the video size, pressure, buttons', () => {
    expect(encodeTouch('down', 100, 200, 576, 1280).toString('hex')).toBe(
      '02' + '00' + 'ffffffffffffffff' + '00000064' + '000000c8' + '0240' + '0500' + 'ffff' + '00000001' + '00000001');
    expect(encodeTouch('move', 101, 201, 576, 1280).toString('hex')).toBe(
      '02' + '02' + 'ffffffffffffffff' + '00000065' + '000000c9' + '0240' + '0500' + 'ffff' + '00000000' + '00000001');
    expect(encodeTouch('up', 101, 201, 576, 1280).toString('hex')).toBe(
      '02' + '01' + 'ffffffffffffffff' + '00000065' + '000000c9' + '0240' + '0500' + '0000' + '00000001' + '00000000');
    expect(encodeTouch('down', 0, 0, 1, 1)).toHaveLength(32);
  });

  it('scroll: 16-bit fixed point of v/16, clamped', () => {
    expect(encodeScroll(10, 20, 576, 1280, 0, -1).toString('hex')).toBe('03' + '0000000a' + '00000014' + '0240' + '0500' + '0000' + 'f800' + '00000000');
    expect(encodeScroll(10, 20, 576, 1280, 16, -16).toString('hex')).toBe('03' + '0000000a' + '00000014' + '0240' + '0500' + '7fff' + '8000' + '00000000');
    expect(encodeScroll(0, 0, 1, 1, 99, 0).readInt16BE(13)).toBe(0x7fff);
  });

  it('keys: down + up with the Android keycodes; text with a 4-byte length', () => {
    expect(encodeKey('back').toString('hex')).toBe('00' + '00' + '00000004' + '00000000' + '00000000' + '00' + '01' + '00000004' + '00000000' + '00000000');
    expect(encodeKey('home').readInt32BE(2)).toBe(3);
    expect(encodeKey('recents').readInt32BE(2)).toBe(187);
    expect(encodeKey('power').readInt32BE(2)).toBe(26);
    expect(encodeKey('enter').readInt32BE(2)).toBe(66);
    expect(encodeKey('backspace').readInt32BE(2)).toBe(67);
    expect(encodeText('hé').toString('hex')).toBe('01' + '00000003' + '68c3a9');
    expect(RESET_VIDEO).toEqual(Buffer.from([17]));
  });

  it('text: at most 300 characters and 300 UTF-8 bytes, control characters removed', () => {
    expect(cleanText('a\u0000b\u001bc\nd\te')).toBe('abc\nd\te');
    expect(cleanText('x'.repeat(400))).toHaveLength(300);
    const emoji = cleanText('😀'.repeat(200));
    expect(Buffer.byteLength(emoji)).toBeLessThanOrEqual(300);
    expect(emoji).toBe('😀'.repeat(75));
    expect(encodeText('x'.repeat(400)).readUInt32BE(1)).toBe(300);
  });

  it('what a window sends is validated and clamped to the video', () => {
    const W = 576, H = 1280;
    expect(controlFromViewer({ t: 'touch', action: 'down', x: -50, y: 99999 }, W, H)).toEqual({ bytes: encodeTouch('down', 0, 1279, W, H), touch: { action: 'down', x: 0, y: 1279 } });
    expect(controlFromViewer({ t: 'touch', action: 'move', x: 10.6, y: 20.2 }, W, H)?.bytes).toEqual(encodeTouch('move', 11, 20, W, H));
    expect(controlFromViewer({ t: 'touch', action: 'tap', x: 1, y: 1 }, W, H)).toBeNull();
    expect(controlFromViewer({ t: 'touch', action: 'down', x: 'a', y: 1 }, W, H)).toBeNull();
    expect(controlFromViewer({ t: 'touch', action: 'down', x: NaN, y: 1 }, W, H)).toBeNull();
    expect(controlFromViewer({ t: 'scroll', x: 5, y: 5, dx: 0, dy: -500 }, W, H)?.bytes).toEqual(encodeScroll(5, 5, W, H, 0, -16));
    expect(controlFromViewer({ t: 'scroll', x: 5, y: 5, dx: 0, dy: 0 }, W, H)).toBeNull();
    expect(controlFromViewer({ t: 'key', key: 'back' }, W, H)?.bytes).toEqual(encodeKey('back'));
    expect(controlFromViewer({ t: 'key', key: 'toString' }, W, H)).toBeNull();
    expect(controlFromViewer({ t: 'key', key: 'volume_up' }, W, H)).toBeNull();
    expect(controlFromViewer({ t: 'text', text: 'hi' }, W, H)?.bytes).toEqual(encodeText('hi'));
    expect(controlFromViewer({ t: 'text', text: '\u0000' }, W, H)).toBeNull();
    expect(controlFromViewer({ t: 'text', text: 'x'.repeat(601) }, W, H)).toBeNull();
    expect(controlFromViewer({ t: 'text', text: 5 }, W, H)).toBeNull();
    expect(controlFromViewer(null, W, H)).toBeNull();
    expect(controlFromViewer({ t: 'reboot' }, W, H)).toBeNull();
  });

  it('the server command line: constants and the scid only', () => {
    expect(serverArgs('emulator-5584', '0badcafe')).toEqual(['-s', 'emulator-5584', 'shell', `CLASSPATH=${DEVICE_JAR}`, 'app_process', '/',
      'com.genymobile.scrcpy.Server', '3.3.4', 'scid=0badcafe', 'log_level=info', 'audio=false', 'control=true', 'tunnel_forward=true',
      'video_codec=h264', 'max_size=1280', 'max_fps=30', 'video_bit_rate=4000000', 'send_device_meta=true', 'send_frame_meta=true', 'send_dummy_byte=true']);
    expect(() => serverArgs('emulator-5584', 'ffffffff; rm')).toThrow();
    expect(() => serverArgs('a b', '0badcafe')).toThrow();
    for (let i = 0; i < 50; i++) { const s = randomScid(); expect(s).toMatch(/^[0-7][0-9a-f]{7}$/); }
  });
});

/* ---------------- the hub, with fake links and fake sockets ---------------- */

class FakeWs extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  bufferedAmount = 0;
  sent: Array<string | Buffer> = [];
  closed: { code: number; reason: string } | null = null;
  send(d: string | Buffer) { this.sent.push(d); }
  close(code = 1000, reason = '') {
    if (this.readyState !== WebSocket.OPEN) return;
    this.readyState = WebSocket.CLOSED;
    this.closed = { code, reason };
    this.emit('close', code, reason);
  }
  terminate() { this.close(1006, ''); }
  json() { return this.sent.filter((x): x is string => typeof x === 'string').map((x) => JSON.parse(x)); }
  frames() { return this.sent.filter((x): x is Buffer => Buffer.isBuffer(x)); }
  say(m: unknown) { this.emit('message', Buffer.from(JSON.stringify(m)), false); }
}
const asWs = (f: FakeWs) => f as unknown as WebSocket;

interface Fake { link: MirrorLink; video: PassThrough; control: Buffer[]; stops: number }
function fakeLink(width = 576, height = 1280): Fake {
  const video = new PassThrough();
  const ctl = new PassThrough();
  const f: Fake = { video, control: [], stops: 0, link: null as unknown as MirrorLink };
  ctl.on('data', (b: Buffer) => f.control.push(b));
  f.link = { name: 'Demo Phone 8', width, height, rest: Buffer.alloc(0), video, control: ctl, stop: async () => { f.stops++; video.destroy(); ctl.destroy(); } };
  return f;
}
function starterOf(links: Fake[], log: string[] = []): MirrorStarter & { calls: number } {
  const s = (async (serial: string) => {
    s.calls++;
    log.push(`start ${serial}`);
    const f = fakeLink();
    links.push(f);
    const stop = f.link.stop;
    f.link.stop = async () => { log.push(`stop ${serial}`); await sleep(30); await stop(); log.push(`stopped ${serial}`); };
    return f.link;
  }) as MirrorStarter & { calls: number };
  s.calls = 0;
  return s;
}
const CFG = packet({ config: true, payload: config(SPS_576x1280) });
const KEY = (pts: bigint) => packet({ key: true, pts, payload: Buffer.from(`key${pts}`) });
const DELTA = (pts: bigint) => packet({ pts, payload: Buffer.from(`delta${pts}`) });
const flagsOf = (w: FakeWs) => w.frames().map((f) => f[0]);

describe('mirror hub: one server per device, shared by its viewers', () => {
  it('first viewer starts it, a second shares it, both get the size and the frames', async () => {
    const links: Fake[] = [];
    const st = starterOf(links);
    const hub = new MirrorHub(st, { idleMs: 50 });
    const a = new FakeWs(), b = new FakeWs();
    hub.attach(asWs(a), 'emulator-5584');
    hub.attach(asWs(b), 'emulator-5584');
    await until(() => a.json().length && b.json().length);
    expect(st.calls).toBe(1);
    expect(a.json()[0]).toEqual({ t: 'meta', name: 'Demo Phone 8', width: 576, height: 1280 });
    const f = links[0];
    f.video.write(Buffer.concat([CFG, DELTA(1n), KEY(2n), DELTA(3n)]));
    await until(() => a.frames().length === 3 && b.frames().length === 3);
    // The delta before the first key frame is skipped (nothing to decode it against).
    expect(flagsOf(a)).toEqual([1, 2, 0]);
    expect(a.frames()[2].subarray(9).toString()).toBe('delta3');
    expect(f.control).toEqual([]); // no reset needed at the start
    expect(hub.viewers('emulator-5584')).toBe(2);
  });

  it('a late viewer gets the size and the last config, asks for a key frame, and waits for it', async () => {
    const links: Fake[] = [];
    const hub = new MirrorHub(starterOf(links), { idleMs: 50, resetEveryMs: 0 });
    const a = new FakeWs();
    hub.attach(asWs(a), 'S1');
    await until(() => links[0] && a.json().length);
    const f = links[0];
    f.video.write(Buffer.concat([CFG, KEY(1n), DELTA(2n)]));
    await until(() => a.frames().length === 3);
    const late = new FakeWs();
    hub.attach(asWs(late), 'S1');
    expect(late.json()).toEqual([{ t: 'meta', name: 'Demo Phone 8', width: 576, height: 1280 }]);
    expect(flagsOf(late)).toEqual([1]);
    await until(() => f.control.length);
    expect(Buffer.concat(f.control)).toEqual(RESET_VIDEO);
    f.video.write(Buffer.concat([DELTA(3n), CFG, KEY(4n), DELTA(5n)]));
    await until(() => late.frames().length === 4);
    expect(flagsOf(late)).toEqual([1, 1, 2, 0]);
    expect(flagsOf(a)).toEqual([1, 2, 0, 0, 1, 2, 0]);
  });

  it('a new SPS with another size (rotation) sends the size again first', async () => {
    const links: Fake[] = [];
    const hub = new MirrorHub(starterOf(links), { idleMs: 50 });
    const a = new FakeWs();
    hub.attach(asWs(a), 'S2');
    await until(() => links[0] && a.json().length);
    links[0].video.write(Buffer.concat([CFG, KEY(1n), packet({ config: true, payload: config(SPS_1278x574) })]));
    await until(() => a.frames().length === 3);
    expect(a.json()).toEqual([{ t: 'meta', name: 'Demo Phone 8', width: 576, height: 1280 }, { t: 'meta', name: 'Demo Phone 8', width: 1278, height: 574 }]);
    expect(a.sent.map((x) => (typeof x === 'string' ? 'json' : x[0]))).toEqual(['json', 1, 2, 'json', 1]);
    // Touches are now clamped to and sized for the new picture.
    a.say({ t: 'touch', action: 'down', x: 5000, y: 5000 });
    await until(() => links[0].control.length);
    expect(Buffer.concat(links[0].control)).toEqual(encodeTouch('down', 1277, 573, 1278, 574));
  });

  it('control from the windows: touches (no move without a down), scroll, keys, text; bad messages ignored', async () => {
    const links: Fake[] = [];
    const hub = new MirrorHub(starterOf(links), { idleMs: 50 });
    const a = new FakeWs();
    hub.attach(asWs(a), 'S3');
    await until(() => links[0] && a.json().length);
    const f = links[0];
    a.say({ t: 'touch', action: 'move', x: 1, y: 1 }); // no down yet: dropped
    a.emit('message', Buffer.from('not json'), false);
    a.emit('message', Buffer.from([1, 2, 3]), true); // binary: ignored
    a.say({ t: 'touch', action: 'down', x: 10, y: 20 });
    a.say({ t: 'touch', action: 'move', x: 11, y: 21 });
    a.say({ t: 'touch', action: 'up', x: 12, y: 22 });
    a.say({ t: 'touch', action: 'up', x: 12, y: 22 }); // already up: dropped
    a.say({ t: 'scroll', x: 5, y: 6, dx: 0, dy: 2 });
    a.say({ t: 'key', key: 'back' });
    a.say({ t: 'text', text: 'hello' });
    a.say({ t: 'key', key: 'nope' });
    const want = Buffer.concat([encodeTouch('down', 10, 20, 576, 1280), encodeTouch('move', 11, 21, 576, 1280), encodeTouch('up', 12, 22, 576, 1280),
      encodeScroll(5, 6, 576, 1280, 0, 2), encodeKey('back'), encodeText('hello')]);
    await until(() => Buffer.concat(f.control).length >= want.length);
    await sleep(20);
    expect(Buffer.concat(f.control)).toEqual(want);
  });

  it('a window closed mid-press lets go of the screen', async () => {
    const links: Fake[] = [];
    const hub = new MirrorHub(starterOf(links), { idleMs: 1000 });
    const a = new FakeWs();
    hub.attach(asWs(a), 'S4');
    await until(() => links[0] && a.json().length);
    a.say({ t: 'touch', action: 'down', x: 10, y: 20 });
    a.say({ t: 'touch', action: 'move', x: 30, y: 40 });
    a.close();
    await until(() => Buffer.concat(links[0].control).length >= 96);
    expect(Buffer.concat(links[0].control).subarray(64)).toEqual(encodeTouch('up', 30, 40, 576, 1280));
    await hub.stopAll();
  });

  it('a window closed mid-press after a rotation lets go inside the new picture, sized for it', async () => {
    const links: Fake[] = [];
    const hub = new MirrorHub(starterOf(links), { idleMs: 1000 });
    const a = new FakeWs();
    hub.attach(asWs(a), 'S4r');
    await until(() => links[0] && a.json().length);
    a.say({ t: 'touch', action: 'down', x: 500, y: 1200 });
    await until(() => links[0].control.length);
    links[0].video.write(packet({ config: true, payload: config(SPS_1278x574) }));
    await until(() => a.json().length === 2);
    a.close();
    await until(() => Buffer.concat(links[0].control).length >= 64);
    expect(Buffer.concat(links[0].control).subarray(32)).toEqual(encodeTouch('up', 500, 573, 1278, 574));
    await hub.stopAll();
  });

  it('stops 10 s (here 60 ms) after the last viewer leaves; a viewer back in time keeps it', async () => {
    const links: Fake[] = [];
    const st = starterOf(links);
    const hub = new MirrorHub(st, { idleMs: 60 });
    const a = new FakeWs();
    hub.attach(asWs(a), 'S5');
    await until(() => links[0] && a.json().length);
    a.close();
    await sleep(20);
    const b = new FakeWs();
    hub.attach(asWs(b), 'S5');
    await sleep(100);
    expect(links[0].stops).toBe(0);
    expect(st.calls).toBe(1);
    expect(b.json()[0]).toMatchObject({ t: 'meta' });
    b.close();
    await until(() => links[0].stops === 1);
    expect(hub.running('S5')).toBe(false);
    expect(b.closed?.code).toBe(1000);
  });

  it('never two servers for one device: a new viewer during a stop waits for it', async () => {
    const links: Fake[] = [];
    const log: string[] = [];
    const hub = new MirrorHub(starterOf(links, log), { idleMs: 10 });
    const a = new FakeWs();
    hub.attach(asWs(a), 'S6');
    await until(() => links[0] && a.json().length);
    a.close();
    await until(() => log.includes('stop S6'));
    const b = new FakeWs();
    hub.attach(asWs(b), 'S6');
    await until(() => b.json().length);
    expect(log).toEqual(['start S6', 'stop S6', 'stopped S6', 'start S6']);
    await hub.stopAll();
  });

  it('all viewers gone while it was still starting: the server is stopped as soon as it is up', async () => {
    let release!: (l: MirrorLink) => void;
    const f = fakeLink();
    const hub = new MirrorHub(() => new Promise<MirrorLink>((r) => { release = r; }), { idleMs: 10 });
    const a = new FakeWs();
    hub.attach(asWs(a), 'S7');
    a.close();
    await sleep(40);
    expect(hub.running('S7')).toBe(false);
    release(f.link);
    await until(() => f.stops === 1);
  });

  it('the device leaving the list, the stream ending, a failed start: viewers told in plain words', async () => {
    const links: Fake[] = [];
    const hub = new MirrorHub(starterOf(links), { idleMs: 50 });
    const a = new FakeWs();
    hub.attach(asWs(a), 'S8');
    await until(() => links[0] && a.json().length);
    hub.devices([{ serial: 'S8', state: 'device', wireless: false }]);
    expect(a.closed).toBeNull();
    hub.devices([{ serial: 'S8', state: 'offline', wireless: false }]);
    expect(a.json().at(-1)).toEqual({ t: 'error', message: 'The phone disconnected.' });
    expect(a.closed?.code).toBe(4000);
    await until(() => links[0].stops === 1);

    const b = new FakeWs();
    hub.attach(asWs(b), 'S9');
    await until(() => links[1] && b.json().length);
    links[1].video.destroy();
    await until(() => b.closed);
    expect(b.json().at(-1)).toEqual({ t: 'error', message: 'The phone stopped sending its screen (it may have disconnected).' });

    const bad = new MirrorHub(async () => { throw new MirrorError('The screen server stopped on the phone: ERROR: boom'); });
    const c = new FakeWs();
    bad.attach(asWs(c), 'S10');
    await until(() => c.closed);
    expect(c.json()).toEqual([{ t: 'error', message: 'The screen server stopped on the phone: ERROR: boom' }]);
    expect(c.closed?.code).toBe(4500);
    expect(bad.running('S10')).toBe(false);
  });

  it('a broken stream stops with an error', async () => {
    const links: Fake[] = [];
    const hub = new MirrorHub(starterOf(links));
    const a = new FakeWs();
    hub.attach(asWs(a), 'S11');
    await until(() => links[0] && a.json().length);
    const h = Buffer.alloc(12);
    h.writeUInt32BE(MAX_PACKET + 1, 8);
    links[0].video.write(h);
    await until(() => a.closed);
    expect(a.json().at(-1).message).toMatch(/^The screen stream broke: video packet too large/);
    await until(() => links[0].stops === 1);
  });

  it('a full socket skips frames, then resumes at a key frame (asking for one)', async () => {
    const links: Fake[] = [];
    const hub = new MirrorHub(starterOf(links), { resetEveryMs: 0, stallMs: 200 });
    const a = new FakeWs();
    hub.attach(asWs(a), 'S12');
    await until(() => links[0] && a.json().length);
    const f = links[0];
    f.video.write(Buffer.concat([CFG, KEY(1n)]));
    await until(() => a.frames().length === 2);
    a.bufferedAmount = MIRROR_BUFFER_CAP;
    f.video.write(Buffer.concat([DELTA(2n), DELTA(3n)]));
    await sleep(30);
    expect(a.frames()).toHaveLength(2);
    a.bufferedAmount = 0;
    f.video.write(DELTA(4n));
    await until(() => f.control.length);
    expect(Buffer.concat(f.control)).toEqual(RESET_VIDEO);
    expect(a.frames()).toHaveLength(2);
    f.video.write(Buffer.concat([CFG, KEY(5n), DELTA(6n)]));
    await until(() => a.frames().length === 5);
    expect(flagsOf(a)).toEqual([1, 2, 1, 2, 0]);
    // Stuck full for longer than stallMs: cut off (its close detaches it).
    a.bufferedAmount = MIRROR_BUFFER_CAP;
    f.video.write(DELTA(7n));
    await sleep(250);
    f.video.write(DELTA(8n));
    await until(() => a.closed);
    expect(a.closed?.code).toBe(1006);
    await hub.stopAll();
  });

  it("a window that couldn't decode asks for a key frame ({ t:'reset' }): rate-limited, and it waits for that key frame", async () => {
    const links: Fake[] = [];
    const hub = new MirrorHub(starterOf(links), { resetEveryMs: 10_000 });
    const a = new FakeWs(), b = new FakeWs();
    hub.attach(asWs(a), 'S12r');
    hub.attach(asWs(b), 'S12r');
    await until(() => links[0] && a.json().length && b.json().length);
    const f = links[0];
    f.video.write(Buffer.concat([CFG, KEY(1n), DELTA(2n)]));
    await until(() => a.frames().length === 3 && b.frames().length === 3);
    expect(controlFromViewer({ t: 'reset' }, 576, 1280)).toBeNull(); // never control bytes of its own
    a.say({ t: 'reset' });
    a.say({ t: 'reset' }); // again within resetEveryMs: folded into one
    await until(() => f.control.length);
    await sleep(30);
    expect(Buffer.concat(f.control)).toEqual(RESET_VIDEO);
    // Until the key frame, the window that asked gets no deltas; the other window still does.
    f.video.write(DELTA(3n));
    await until(() => b.frames().length === 4);
    expect(a.frames()).toHaveLength(3);
    f.video.write(Buffer.concat([CFG, KEY(4n), DELTA(5n)]));
    await until(() => a.frames().length === 6 && b.frames().length === 7);
    expect(flagsOf(a)).toEqual([1, 2, 0, 1, 2, 0]);
    expect(flagsOf(b)).toEqual([1, 2, 0, 0, 1, 2, 0]);
    await hub.stopAll();
  });

  it('a config skipped while full (a rotation) still comes before the next key frame', async () => {
    const links: Fake[] = [];
    const hub = new MirrorHub(starterOf(links), { resetEveryMs: 0 });
    const a = new FakeWs();
    hub.attach(asWs(a), 'S12c');
    await until(() => links[0] && a.json().length);
    const f = links[0];
    f.video.write(Buffer.concat([CFG, KEY(1n)]));
    await until(() => a.frames().length === 2);
    const CFG2 = packet({ config: true, payload: config(SPS_1278x574) });
    a.bufferedAmount = MIRROR_BUFFER_CAP;
    f.video.write(CFG2);
    await until(() => a.json().length === 2); // the new size still goes out (it is tiny)
    expect(a.frames()).toHaveLength(2);
    a.bufferedAmount = 0;
    f.video.write(KEY(2n));
    await until(() => a.frames().length === 4);
    expect(a.frames()[2]).toEqual(Buffer.concat([Buffer.from([1]), CFG2.subarray(0, 8), CFG2.subarray(12)]).fill(0, 1, 9));
    expect(flagsOf(a)).toEqual([1, 2, 1, 2]);
    await hub.stopAll();
  });

  it('stopAll (shutdown) ends every stream and waits for the servers', async () => {
    const links: Fake[] = [];
    const hub = new MirrorHub(starterOf(links));
    const a = new FakeWs(), b = new FakeWs();
    hub.attach(asWs(a), 'A1');
    hub.attach(asWs(b), 'B1');
    await until(() => links.length === 2 && a.json().length && b.json().length);
    await hub.stopAll();
    expect(links.map((l) => l.stops)).toEqual([1, 1]);
    expect(a.json().at(-1)).toEqual({ t: 'error', message: 'CodeWorks is restarting.' });
    expect(hub.running('A1') || hub.running('B1')).toBe(false);
  });

  it('stopped while still starting: the start is aborted at once, not waited for', async () => {
    let signal: AbortSignal | undefined;
    const hub = new MirrorHub((_serial, sig) => {
      signal = sig;
      return new Promise<MirrorLink>((_r, rej) => sig!.addEventListener('abort', () => rej(new MirrorError('stopped'))));
    }, { idleMs: 10 });
    const a = new FakeWs();
    hub.attach(asWs(a), 'S21');
    await until(() => signal);
    expect(signal!.aborted).toBe(false);
    a.close();
    await until(() => signal!.aborted);
    expect(hub.running('S21')).toBe(false);
    await hub.stopAll(); // nothing left to wait for
  });

  it('a new viewer during a stop, gone again before the old server ended: the new one is never started', async () => {
    const links: Fake[] = [];
    const log: string[] = [];
    const hub = new MirrorHub(starterOf(links, log), { idleMs: 10 });
    const a = new FakeWs();
    hub.attach(asWs(a), 'S24');
    await until(() => links[0] && a.json().length);
    a.close();
    await until(() => log.includes('stop S24'));
    const b = new FakeWs();
    hub.attach(asWs(b), 'S24');
    await hub.stopAll();
    expect(log).toEqual(['start S24', 'stop S24', 'stopped S24']);
  });

  it('shutdown aborts live servers and ones already ending (no grace period); a normal stop keeps its grace', async () => {
    const signals: AbortSignal[] = [];
    const links: Fake[] = [];
    const hub = new MirrorHub(async (serial, sig) => {
      signals.push(sig!);
      const f = fakeLink();
      links.push(f);
      if (serial === 'S23') {
        // A server slow to end: only its abort hurries it.
        const stop = f.link.stop;
        f.link.stop = async () => { await new Promise<void>((r) => sig!.addEventListener('abort', () => r())); await stop(); };
      }
      return f.link;
    }, { idleMs: 10 });
    const a = new FakeWs(), b = new FakeWs();
    hub.attach(asWs(a), 'S22');
    hub.attach(asWs(b), 'S23');
    await until(() => a.json().length && b.json().length);
    b.close(); // S23 idles out: its slow stop begins
    await until(() => !hub.running('S23'));
    await sleep(30);
    expect(signals.map((x) => x.aborted)).toEqual([false, false]);
    expect(links[1].stops).toBe(0);
    await hub.stopAll();
    expect(signals.map((x) => x.aborted)).toEqual([true, true]);
    expect(links.map((l) => l.stops)).toEqual([1, 1]);
  });

  it('the heartbeat sees a slow window as moving while its queued video goes out, and a stuck one as not', async () => {
    const links: Fake[] = [];
    const hub = new MirrorHub(starterOf(links));
    const a = new FakeWs();
    expect(hub.moving(asWs(a))).toBe(false); // not a viewer
    hub.attach(asWs(a), 'S20');
    await until(() => links[0] && a.json().length);
    const f = links[0];
    const big = (pts: bigint) => packet({ key: true, pts, payload: Buffer.alloc(100_000) });
    f.video.write(Buffer.concat([CFG, big(1n)]));
    await until(() => a.frames().length === 2);
    const sent = a.frames().reduce((n, b) => n + b.length, 0);
    a.bufferedAmount = sent; // nothing has gone out yet
    expect(hub.moving(asWs(a))).toBe(false); // the first beat only takes a reading
    expect(hub.moving(asWs(a))).toBe(false); // queued, and nothing went out since
    a.bufferedAmount = sent - 50_000;
    expect(hub.moving(asWs(a))).toBe(true); // some went out
    f.video.write(big(2n));
    await until(() => a.frames().length === 3);
    a.bufferedAmount = sent; // the queue grew, but by less than was added: it still moves
    expect(hub.moving(asWs(a))).toBe(true);
    expect(hub.moving(asWs(a))).toBe(false); // stuck
    a.bufferedAmount = 0;
    expect(hub.moving(asWs(a))).toBe(false); // nothing queued: its pong is not held up
    await hub.stopAll();
  });

  it('the buffer cap is small enough to drain within one 30 s beat at 0.6 Mbit/s', () => {
    expect(MIRROR_BUFFER_CAP).toBeLessThanOrEqual(0.6e6 / 8 * 30);
  });
});

describe('the Logcat and live-screen heartbeat (ws.ts)', () => {
  class PingWs extends FakeWs { pings = 0; ping() { this.pings++; } }
  it('no pong by the next beat: cut off, unless its queued video is still moving (kept, not pinged again)', () => {
    const alive = new WeakSet<WebSocket>();
    const ok = new PingWs(), dead = new PingWs(), slow = new PingWs(), stuck = new PingWs();
    const all = [ok, dead, slow, stuck];
    const moving = new Set<PingWs>([slow]);
    const asked: PingWs[] = [];
    for (const c of all) alive.add(asWs(c));
    const beat = () => heartbeat(all.map(asWs), alive, (c) => { const p = c as unknown as PingWs; asked.push(p); return moving.has(p); });
    beat();
    expect(all.map((c) => c.pings)).toEqual([1, 1, 1, 1]);
    expect(asked).toEqual(all); // asked every beat, answered or not (it compares with the last beat)
    alive.add(asWs(ok)); // only ok answers
    beat();
    expect(ok.closed).toBeNull();
    expect(ok.pings).toBe(2);
    expect(dead.closed?.code).toBe(1006);
    expect(stuck.closed?.code).toBe(1006);
    expect(slow.closed).toBeNull();
    expect(slow.pings).toBe(1); // its ping is still on its way
    // The slow one's pong arrives: pinged as usual again.
    alive.add(asWs(slow));
    alive.add(asWs(ok));
    beat();
    expect(slow.pings).toBe(2);
    // Then its queue stops moving and no pong comes: cut off.
    moving.delete(slow);
    alive.add(asWs(ok));
    beat();
    expect(slow.closed?.code).toBe(1006);
    expect(ok.closed).toBeNull();
  });
});

/* ---------------- startScrcpy against a fake adb and a fake scrcpy server ---------------- */

const FAKE = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-fakeadb-mirror-'));
const FAKE_ADB = path.join(FAKE, 'adb');
const CALLS = path.join(FAKE, 'calls.log');
const JAR = path.join(FAKE, 'server.jar');
const JAR_BYTES = Buffer.from('not really a jar, just bytes to hash');
const JAR_SHA = crypto.createHash('sha256').update(JAR_BYTES).digest('hex');
const DEVICES = path.join(FAKE, 'devices.txt');

const SCRIPT = `#!${process.execPath}
const fs = require('fs');
const path = require('path');
const dir = process.env.FAKE_MIRROR_DIR;
const a = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'calls.log'), JSON.stringify(a) + '\\n');
let c = a;
if (a[0] === '-s') c = a.slice(2);
if (c[0] === 'push') { fs.copyFileSync(c[1], path.join(dir, 'pushed.jar')); process.stdout.write(c[1] + ': 1 file pushed.\\n'); }
else if (c[0] === 'forward' && c[1] === 'tcp:0') process.stdout.write(fs.readFileSync(path.join(dir, 'port.txt'), 'utf8') + '\\n');
else if (c[0] === 'forward' && c[1] === '--remove') process.exit(0);
else if (c[0] === 'shell' && c[2] === 'app_process') {
  fs.writeFileSync(path.join(dir, 'server.pid'), String(process.pid));
  fs.appendFileSync(path.join(dir, 'servers.log'), process.pid + '\\n');
  if (fs.existsSync(path.join(dir, 'fail'))) { process.stderr.write('[server] ERROR: Could not open video stream\\n'); process.exit(1); }
  process.stdout.write('[server] INFO: Device: [Google] fake (Android 15)\\n');
  // The real server ends when its sockets close; the fake one when the fake device server says so. It also ends when
  // its test is gone (the temp folder removed, or the test worker died and it was handed to another parent): a fake
  // left behind would otherwise poll a deleted folder forever (one was found 4 hours after a run, 2026-10-11).
  const parent = process.ppid;
  setInterval(() => { if (fs.existsSync(path.join(dir, 'server.stop')) || !fs.existsSync(dir) || process.ppid !== parent) process.exit(0); }, 30);
}
else { process.stderr.write('fake adb: unknown ' + c.join(' ') + '\\n'); process.exit(1); }
`;

const calls = (): string[][] => { try { return fs.readFileSync(CALLS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** Every fake scrcpy server (adb shell child) started since the last check. */
const SERVERS = path.join(FAKE, 'servers.log');
const serverPids = (): number[] => { try { return fs.readFileSync(SERVERS, 'utf8').split('\n').filter(Boolean).map(Number); } catch { return []; } };

/** A fake scrcpy server behind the "forward": not ready for the first `notReady` connections, then video + control. */
let device: net.Server;
let devicePort = 0;
let notReady = 0;
let deviceControl: Buffer[] = [];
let deviceVideo: net.Socket | null = null;
/** Every socket of the fake device that is still open (afterAll closes them). */
const deviceSockets = new Set<net.Socket>();
let conns = 0;
function nameField(name: string) { const b = Buffer.alloc(64); b.write(name); return b; }
const videoHeader = (codec = 0x68323634, w = 576, h = 1280) => { const b = Buffer.alloc(12); b.writeUInt32BE(codec, 0); b.writeUInt32BE(w, 4); b.writeUInt32BE(h, 8); return b; };
let headerToSend = () => Buffer.concat([nameField('sdk_gphone64_x86_64'), videoHeader(), CFG]);

describe('starting the scrcpy server (fake adb, fake device)', () => {
  let saved: Record<string, string | undefined>;
  beforeAll(async () => {
    saved = { CODEWORKS_ADB: process.env.CODEWORKS_ADB, FAKE_MIRROR_DIR: process.env.FAKE_MIRROR_DIR };
    fs.writeFileSync(FAKE_ADB, SCRIPT, { mode: 0o755 });
    fs.writeFileSync(JAR, JAR_BYTES);
    device = net.createServer((s) => {
      conns++;
      deviceSockets.add(s);
      s.on('close', () => deviceSockets.delete(s));
      if (notReady > 0) { notReady--; s.destroy(); return; }
      if (!deviceVideo) {
        deviceVideo = s;
        s.on('close', () => fs.writeFileSync(path.join(FAKE, 'server.stop'), ''));
        s.write(Buffer.from([0])); // the dummy byte
        return;
      }
      s.on('data', (b: Buffer) => deviceControl.push(b));
      deviceVideo.write(headerToSend()); // name + codec meta once both sockets are in
    });
    await new Promise<void>((r) => device.listen(0, '127.0.0.1', () => r()));
    devicePort = (device.address() as AddressInfo).port;
    fs.writeFileSync(path.join(FAKE, 'port.txt'), String(devicePort));
    process.env.CODEWORKS_ADB = FAKE_ADB;
    process.env.FAKE_MIRROR_DIR = FAKE;
  });
  afterAll(async () => {
    // A link a failed test left open keeps its sockets, and close() would wait for them. Closed here while the temp
    // folder still exists: the video socket's close writes server.stop, so a fake server still running ends too.
    await Promise.all([...deviceSockets].map((s) => new Promise((r) => { s.once('close', r); s.destroy(); })));
    await new Promise((r) => device.close(r));
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  });
  // Every test ends with its adb shell child gone: startScrcpy's stop() and failed starts must end it, not leave it to
  // the test. One still running here is killed (and the test fails). One that starts too late to be listed here (a busy
  // box) is not, but it still ends by itself: when the fake device's video socket closes (server.stop; afterAll closes
  // any left open), or at the latest when the temp folder is removed or its test worker dies.
  afterEach(() => {
    const left = serverPids().filter(alive);
    for (const pid of left) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    fs.rmSync(SERVERS, { force: true });
    expect(left, 'a fake scrcpy server (the adb shell child) was left running').toEqual([]);
  });
  const reset = () => {
    fs.rmSync(CALLS, { force: true }); fs.rmSync(path.join(FAKE, 'server.stop'), { force: true }); fs.rmSync(path.join(FAKE, 'fail'), { force: true });
    fs.rmSync(path.join(FAKE, 'pushed.jar'), { force: true }); fs.rmSync(path.join(FAKE, 'server.pid'), { force: true });
    deviceVideo = null; deviceControl = []; conns = 0;
  };

  it('refuses a jar that is not the official release, before touching the phone', async () => {
    reset();
    await expect(startScrcpy('emulator-5584', { jar: JAR, sha256: '0'.repeat(64) })).rejects.toThrow(/does not match the official scrcpy release/);
    await expect(startScrcpy('emulator-5584', { jar: path.join(FAKE, 'missing.jar'), sha256: JAR_SHA })).rejects.toThrow(/missing/);
    await expect(startScrcpy('a b')).rejects.toThrow(MirrorError);
    expect(calls()).toEqual([]);
  });

  it('pushes the checked jar, starts the server, retries until it listens, reads the header, and stops cleanly', async () => {
    reset();
    notReady = 3;
    const link = await startScrcpy('emulator-5584', { jar: JAR, sha256: JAR_SHA });
    expect(conns).toBe(5); // 3 refused while "starting", then video and control
    expect({ name: link.name, width: link.width, height: link.height }).toEqual({ name: 'sdk_gphone64_x86_64', width: 576, height: 1280 });
    expect(fs.readFileSync(path.join(FAKE, 'pushed.jar'))).toEqual(JAR_BYTES);
    const c = calls();
    expect(c[0].slice(0, 3)).toEqual(['-s', 'emulator-5584', 'push']);
    expect(c[0][4]).toBe(DEVICE_JAR);
    expect(c[0][3]).not.toBe(JAR); // a private copy of the checked bytes
    expect(fs.existsSync(c[0][3])).toBe(false); // removed after the push
    const shell = c.find((x) => x[2] === 'shell')!;
    const scid = shell[8].slice(5);
    expect(shell).toEqual(serverArgs('emulator-5584', scid));
    expect(c).toContainEqual(['-s', 'emulator-5584', 'forward', 'tcp:0', `localabstract:scrcpy_${scid}`]);

    // The bytes read past the header are the start of the stream, and the socket is paused until the hub listens.
    const parser = new PacketParser();
    const packets = parser.push(link.rest);
    link.video.on('data', (b: Buffer) => packets.push(...parser.push(b)));
    link.video.resume();
    await until(() => packets.length);
    expect(packets.map((p) => p.config)).toEqual([true]);
    link.control.write(encodeKey('back'));
    await until(() => Buffer.concat(deviceControl).length === 28);
    expect(Buffer.concat(deviceControl)).toEqual(encodeKey('back'));

    const pid = Number(fs.readFileSync(path.join(FAKE, 'server.pid'), 'utf8'));
    expect(alive(pid)).toBe(true);
    await link.stop();
    expect(alive(pid)).toBe(false);
    expect(calls().at(-1)).toEqual(['-s', 'emulator-5584', 'forward', '--remove', `tcp:${devicePort}`]);
    await link.stop(); // twice is harmless
    expect(calls().filter((x) => x[3] === '--remove')).toHaveLength(1);
  });

  it('the server dying on the phone ends the link (the hub sees the video close)', async () => {
    reset();
    notReady = 0;
    const link = await startScrcpy('emulator-5584', { jar: JAR, sha256: JAR_SHA });
    const closed = new Promise((r) => link.video.on('close', r));
    link.video.resume();
    fs.writeFileSync(path.join(FAKE, 'server.stop'), '');
    await closed;
    await link.stop();
  });

  it('a server that fails says why, and nothing is left behind', async () => {
    reset();
    notReady = 1000;
    fs.writeFileSync(path.join(FAKE, 'fail'), '');
    await expect(startScrcpy('emulator-5584', { jar: JAR, sha256: JAR_SHA })).rejects.toThrow('The screen server stopped on the phone: [server] ERROR: Could not open video stream');
    expect(calls().at(-1)).toEqual(['-s', 'emulator-5584', 'forward', '--remove', `tcp:${devicePort}`]);
    notReady = 0;
  });

  it('a phone that cannot encode (codec id 1) is refused plainly', async () => {
    reset();
    const before = headerToSend;
    headerToSend = () => Buffer.concat([nameField('x'), videoHeader(1)]);
    try {
      await expect(startScrcpy('emulator-5584', { jar: JAR, sha256: JAR_SHA })).rejects.toThrow(/^The phone could not start its screen encoder/);
      const pid = Number(fs.readFileSync(path.join(FAKE, 'server.pid'), 'utf8'));
      expect(alive(pid)).toBe(false);
    } finally { headerToSend = before; }
  });

  it('a server that never listens times out', async () => {
    reset();
    notReady = 1_000_000;
    await expect(startScrcpy('emulator-5584', { jar: JAR, sha256: JAR_SHA, connectTimeoutMs: 400 })).rejects.toThrow('The screen server did not answer in time.');
    notReady = 0;
  }, 10_000);

  it('aborted before it starts: refused, nothing run', async () => {
    reset();
    const ac = new AbortController();
    ac.abort();
    await expect(startScrcpy('emulator-5584', { jar: JAR, sha256: JAR_SHA, signal: ac.signal })).rejects.toThrow('The live screen was stopped while it started.');
    expect(calls()).toEqual([]);
  });

  it('aborted while the server is not listening yet: the adb shell killed and the forward removed at once', async () => {
    reset();
    notReady = 1_000_000;
    const ac = new AbortController();
    const started = Date.now();
    const p = startScrcpy('emulator-5584', { jar: JAR, sha256: JAR_SHA, connectTimeoutMs: 20_000, signal: ac.signal });
    const failed = p.then(() => null, (e: Error) => e);
    const pid = await until(() => { try { return Number(fs.readFileSync(path.join(FAKE, 'server.pid'), 'utf8')) || 0; } catch { return 0; } });
    await until(() => conns >= 2); // in the connect loop
    ac.abort();
    expect((await failed)?.message).toBe('The live screen was stopped while it started.');
    expect(Date.now() - started).toBeLessThan(5000); // not the 20 s connect timeout
    expect(alive(pid)).toBe(false);
    expect(calls().at(-1)).toEqual(['-s', 'emulator-5584', 'forward', '--remove', `tcp:${devicePort}`]);
    notReady = 0;
  }, 15_000);

  it('a running link aborted (shutdown): the adb shell is killed and stop() still removes the forward', async () => {
    reset();
    notReady = 0;
    const ac = new AbortController();
    const link = await startScrcpy('emulator-5584', { jar: JAR, sha256: JAR_SHA, signal: ac.signal });
    const pid = await until(() => { try { return Number(fs.readFileSync(path.join(FAKE, 'server.pid'), 'utf8')) || 0; } catch { return 0; } });
    expect(alive(pid)).toBe(true);
    const closed = new Promise((r) => link.video.on('close', r));
    ac.abort();
    await closed;
    await until(() => !alive(pid), 1000);
    await link.stop();
    expect(calls().at(-1)).toEqual(['-s', 'emulator-5584', 'forward', '--remove', `tcp:${devicePort}`]);
  });
});

/* ---------------- the /ws/mirror socket ---------------- */

describe('the /ws/mirror socket', () => {
  let t: TestCtx;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let port = 0;
  let adbServer: net.Server;
  const links: Fake[] = [];
  let saved: string | undefined;

  beforeAll(async () => {
    fs.writeFileSync(DEVICES, 'emulator-5584\tdevice product:sdk model:sdk_gphone64 device:emu transport_id:4\n');
    adbServer = net.createServer((sock) => {
      let buf = '';
      sock.on('data', (b) => {
        buf += b.toString('latin1');
        if (buf.length < 4 || buf.length < 4 + parseInt(buf.slice(0, 4), 16)) return;
        const body = Buffer.from(fs.readFileSync(DEVICES, 'utf8'));
        sock.end(Buffer.concat([Buffer.from('OKAY' + body.length.toString(16).padStart(4, '0')), body]));
      });
    });
    await new Promise<void>((r) => adbServer.listen(0, '127.0.0.1', () => r()));
    saved = process.env.CODEWORKS_ADB_PORT;
    process.env.CODEWORKS_ADB_PORT = String((adbServer.address() as AddressInfo).port);
    t = makeCtx([]);
    mirrorHub(t.ctx, starterOf(links), { idleMs: 50 });
    setFeatureOnForTests((id) => (id === 'android-tools' ? true : undefined)); // Android tools on, as at home
    app = await buildApp(t.ctx, []);
    attachWebSockets(app, t.ctx);
    await app.listen({ host: '127.0.0.1', port: 0 });
    port = (app.server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    setFeatureOnForTests(null);
    await app.close();
    await new Promise((r) => adbServer.close(r));
    if (saved === undefined) delete process.env.CODEWORKS_ADB_PORT; else process.env.CODEWORKS_ADB_PORT = saved;
    await t.cleanup();
    fs.rmSync(FAKE, { recursive: true, force: true });
  });

  const openWs = (q: string, origin = `http://127.0.0.1:${port}`, cookie = t.cookie) => new WebSocket(`ws://127.0.0.1:${port}/ws/mirror?${q}`, { headers: { cookie, origin } });
  const refused = (ws: WebSocket) => new Promise<number>((r) => { ws.on('unexpected-response', (_q, res) => r(res.statusCode ?? 0)); ws.on('close', (c) => r(c)); ws.on('error', () => undefined); });

  it('refuses without login or origin, bad or unknown serials', async () => {
    expect(await refused(openWs('serial=emulator-5584', 'http://evil.example'))).toBe(403);
    expect(await refused(openWs('serial=emulator-5584', `http://127.0.0.1:${port}`, ''))).toBe(401);
    expect(await refused(openWs('serial=' + encodeURIComponent('a;b')))).toBe(400);
    const ws = openWs('serial=UNKNOWN1');
    const msgs: unknown[] = [];
    ws.on('message', (m) => msgs.push(JSON.parse(String(m))));
    expect(await refused(ws)).toBe(4404);
    expect(msgs).toEqual([{ t: 'error', message: 'That phone is not connected.' }]);
    expect(links).toHaveLength(0);
  });

  it('meta, binary frames and control end to end; the device leaving the list stops it; shutdown stops it', async () => {
    const ws = openWs('serial=emulator-5584');
    const json: Array<Record<string, unknown>> = [];
    const bin: Buffer[] = [];
    ws.on('message', (m, isBinary) => { if (isBinary) bin.push(m as Buffer); else json.push(JSON.parse(String(m))); });
    await until(() => json.length);
    expect(json[0]).toEqual({ t: 'meta', name: 'Demo Phone 8', width: 576, height: 1280 });
    links[0].video.write(Buffer.concat([CFG, KEY(9n)]));
    await until(() => bin.length === 2);
    expect(bin[0][0]).toBe(1);
    expect(bin[1].subarray(9).toString()).toBe('key9');
    ws.send(JSON.stringify({ t: 'touch', action: 'down', x: 100, y: 200 }));
    ws.send(JSON.stringify({ t: 'touch', action: 'up', x: 100, y: 200 }));
    ws.send(JSON.stringify({ t: 'key', key: 'home' }));
    await until(() => Buffer.concat(links[0].control).length >= 92);
    expect(Buffer.concat(links[0].control)).toEqual(Buffer.concat([encodeTouch('down', 100, 200, 576, 1280), encodeTouch('up', 100, 200, 576, 1280), encodeKey('home')]));

    // The device goes away: the next device-list change stops the stream.
    const closed = new Promise<number>((r) => ws.on('close', (c) => r(c)));
    fs.writeFileSync(DEVICES, '');
    t.ctx.bus.broadcast({ t: 'android', android: { devices: [], at: Date.now() } });
    expect(await closed).toBe(4000);
    expect(json.at(-1)).toEqual({ t: 'error', message: 'The phone disconnected.' });
    await until(() => links[0].stops === 1);

    // Back, watched again, then CodeWorks shuts down: preClose stops the server.
    fs.writeFileSync(DEVICES, 'emulator-5584\tdevice product:sdk model:sdk_gphone64 device:emu transport_id:4\n');
    const ws2 = openWs('serial=emulator-5584');
    const got2: unknown[] = [];
    ws2.on('message', (m, isBinary) => { if (!isBinary) got2.push(JSON.parse(String(m))); });
    ws2.on('error', () => undefined);
    await until(() => got2.length);
    expect(links).toHaveLength(2);
    await app.close();
    expect(links[1].stops).toBe(1);
  });
});
