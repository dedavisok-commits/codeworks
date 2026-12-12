import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { Duplex } from 'node:stream';
import { WebSocket } from 'ws';
import { adb, adbSpawn, flatText, SERIAL_RE, type Device } from './adb.js';
import { profile } from '../../profile/index.js';

/**
 * The Phone window's live screen: the official scrcpy server runs on the phone (or emulator), its
 * H.264 stream comes back through an adb forward and is relayed to every window watching that device, and the
 * windows' clicks, swipes, scrolls, keys and text go back as scrcpy control messages. One server per device, started
 * by the first viewer and stopped 10 s after the last one leaves, when the device disappears, or on shutdown.
 *
 * Nothing here builds a shell string: the jar is checked against the official release's sha256 before it is pushed,
 * and the server's command line is made of constants plus a random hex scid.
 */

export const SCRCPY_VERSION = '3.3.4';
export const SCRCPY_JAR = path.join(profile().androidHome, 'scrcpy', 'scrcpy-server-v3.3.4.jar');
export const SCRCPY_SHA256 = '8588238c9a5a00aa542906b6ec7e6d5541d9ffb9b5d0f6e1bc0e365e2303079e';
export const DEVICE_JAR = '/data/local/tmp/cw-scrcpy-server.jar';
const SERVER_ARGS = ['log_level=info', 'audio=false', 'control=true', 'tunnel_forward=true', 'video_codec=h264', 'max_size=1280',
  'max_fps=30', 'video_bit_rate=4000000', 'send_device_meta=true', 'send_frame_meta=true', 'send_dummy_byte=true'];
/** "h264" as the codec id scrcpy sends. 0 / 1: the phone disabled the stream / failed to configure it. */
const CODEC_H264 = 0x68323634;
/** A video packet bigger than this is a broken stream, not a frame. */
export const MAX_PACKET = 16 * 1024 * 1024;
/**
 * A viewer whose socket has this much unsent skips frames (and resumes at the next key frame). Kept small (about 4 s
 * of the 4 Mbit/s stream): less lag on a slow link, and the queue drains in pieces small enough that the heartbeat
 * sees it move between beats down to about 0.6 Mbit/s (ws.ts heartbeat(), MirrorHub.moving()).
 */
export const MIRROR_BUFFER_CAP = 2 * 1024 * 1024;
export const TEXT_MAX = 300;

export class MirrorError extends Error {}

/* ---------------- the video stream: 12-byte headers + Annex B payloads ---------------- */

export interface VideoPacket {
  config: boolean;
  key: boolean;
  pts: bigint;
  /** What the viewers get: [flags (1 = config, 2 = key)][8-byte pts][payload]. */
  frame: Buffer;
}

/**
 * scrcpy's frame meta: 8 bytes of PTS whose top bit marks a config packet (SPS/PPS) and the next a key frame, then a
 * 4-byte length, then the packet. TCP may split or merge them anywhere; the payload is copied once, straight into the
 * frame the viewers get.
 */
export class PacketParser {
  private hdr = Buffer.alloc(12);
  private hdrFill = 0;
  private cur: { p: VideoPacket; len: number; filled: number } | null = null;

  push(b: Buffer): VideoPacket[] {
    const out: VideoPacket[] = [];
    let i = 0;
    while (i < b.length) {
      if (!this.cur) {
        const n = Math.min(12 - this.hdrFill, b.length - i);
        b.copy(this.hdr, this.hdrFill, i, i + n);
        this.hdrFill += n;
        i += n;
        if (this.hdrFill < 12) break;
        this.hdrFill = 0;
        const ptsFlags = this.hdr.readBigUInt64BE(0);
        const len = this.hdr.readUInt32BE(8);
        if (len > MAX_PACKET) throw new MirrorError(`video packet too large (${len} bytes)`);
        const config = (ptsFlags >> 63n & 1n) === 1n;
        const key = (ptsFlags >> 62n & 1n) === 1n;
        const pts = ptsFlags & ((1n << 62n) - 1n);
        const frame = Buffer.allocUnsafe(9 + len);
        frame[0] = (config ? 1 : 0) | (key ? 2 : 0);
        frame.writeBigUInt64BE(pts, 1);
        this.cur = { p: { config, key, pts, frame }, len, filled: 0 };
      } else {
        const c = this.cur;
        const n = Math.min(c.len - c.filled, b.length - i);
        b.copy(c.p.frame, 9 + c.filled, i, i + n);
        c.filled += n;
        i += n;
      }
      if (this.cur && this.cur.filled === this.cur.len) { out.push(this.cur.p); this.cur = null; }
    }
    return out;
  }
}

/* ---------------- the picture size from the SPS (a rotation sends a new config packet) ---------------- */

/** NAL units of an Annex B buffer (start codes 00 00 01 or 00 00 00 01). */
export function annexBNals(b: Buffer): Buffer[] {
  const starts: { at: number; len: number }[] = [];
  for (let i = 0; i + 2 < b.length; i++) {
    if (b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1) { starts.push({ at: i, len: 3 }); i += 2; }
  }
  const out: Buffer[] = [];
  for (let k = 0; k < starts.length; k++) {
    const from = starts[k].at + starts[k].len;
    let to = k + 1 < starts.length ? starts[k + 1].at : b.length;
    while (to > from && b[to - 1] === 0) to--; // the leading zero of a 4-byte start code, trailing zeros
    if (to > from) out.push(b.subarray(from, to));
  }
  return out;
}

class Bits {
  private pos = 0;
  constructor(private b: Buffer) {}
  bit(): number {
    if (this.pos >= this.b.length * 8) throw new MirrorError('SPS too short');
    const v = (this.b[this.pos >> 3] >> (7 - (this.pos & 7))) & 1;
    this.pos++;
    return v;
  }
  bits(n: number): number { let v = 0; for (let i = 0; i < n; i++) v = v * 2 + this.bit(); return v; }
  ue(): number {
    let zeros = 0;
    while (this.bit() === 0) { if (++zeros > 31) throw new MirrorError('bad SPS'); }
    return 2 ** zeros - 1 + this.bits(zeros);
  }
  se(): number { const k = this.ue(); return k % 2 ? (k + 1) / 2 : -(k / 2); }
}

/** The picture size an H.264 SPS NAL unit (with its header byte) describes, cropping included. */
export function spsSize(nal: Buffer): { width: number; height: number } | null {
  if (!nal.length || (nal[0] & 0x1f) !== 7) return null;
  // Remove the emulation prevention bytes (00 00 03 → 00 00).
  const rbsp: number[] = [];
  let zeros = 0;
  for (let i = 1; i < nal.length; i++) {
    const x = nal[i];
    if (zeros >= 2 && x === 3) { zeros = 0; continue; }
    rbsp.push(x);
    zeros = x === 0 ? zeros + 1 : 0;
  }
  try {
    const r = new Bits(Buffer.from(rbsp));
    const profile = r.bits(8);
    r.bits(16); // constraint flags, level
    r.ue(); // seq_parameter_set_id
    let chroma = 1;
    let separate = 0;
    if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
      chroma = r.ue();
      if (chroma === 3) separate = r.bit();
      r.ue(); r.ue(); // bit depths
      r.bit(); // qpprime_y_zero_transform_bypass
      if (r.bit()) { // seq_scaling_matrix_present
        for (let i = 0; i < (chroma !== 3 ? 8 : 12); i++) {
          if (!r.bit()) continue;
          const size = i < 6 ? 16 : 64;
          let last = 8, next = 8;
          for (let j = 0; j < size; j++) {
            if (next !== 0) next = (last + r.se() + 256) % 256;
            last = next === 0 ? last : next;
          }
        }
      }
    }
    r.ue(); // log2_max_frame_num_minus4
    const pocType = r.ue();
    if (pocType === 0) r.ue();
    else if (pocType === 1) {
      r.bit(); r.se(); r.se();
      const n = r.ue();
      for (let i = 0; i < n; i++) r.se();
    }
    r.ue(); // max_num_ref_frames
    r.bit(); // gaps_in_frame_num_value_allowed
    const wMbs = r.ue() + 1;
    const hUnits = r.ue() + 1;
    const frameMbsOnly = r.bit();
    if (!frameMbsOnly) r.bit();
    r.bit(); // direct_8x8_inference
    let cl = 0, cr = 0, ct = 0, cb = 0;
    if (r.bit()) { cl = r.ue(); cr = r.ue(); ct = r.ue(); cb = r.ue(); }
    const arrayType = separate ? 0 : chroma;
    const unitX = arrayType === 0 ? 1 : arrayType === 3 ? 1 : 2;
    const unitY = (arrayType === 0 ? 1 : arrayType === 1 ? 2 : 1) * (2 - frameMbsOnly);
    const width = wMbs * 16 - unitX * (cl + cr);
    const height = (2 - frameMbsOnly) * hUnits * 16 - unitY * (ct + cb);
    return width > 0 && height > 0 && width <= 16384 && height <= 16384 ? { width, height } : null;
  } catch { return null; }
}

/** The size in a config packet's SPS, if it has one. */
export function configSize(payload: Buffer): { width: number; height: number } | null {
  for (const nal of annexBNals(payload)) { const s = spsSize(nal); if (s) return s; }
  return null;
}

/* ---------------- control messages (scrcpy 3.3.4's ControlMessageReader, byte for byte) ---------------- */

export const KEYCODES = { back: 4, home: 3, recents: 187, power: 26, enter: 66, backspace: 67 } as const;
export type KeyName = keyof typeof KEYCODES;
const TOUCH_ACTION = { down: 0, up: 1, move: 2 } as const;
export type TouchAction = keyof typeof TOUCH_ACTION;

/** INJECT_KEYCODE (type 0): action (0 down / 1 up), keycode, repeat, meta state. 14 bytes. */
export function encodeKeycode(action: 0 | 1, keycode: number): Buffer {
  const b = Buffer.alloc(14);
  b[0] = 0;
  b[1] = action;
  b.writeInt32BE(keycode, 2);
  return b; // repeat 0, meta state 0
}
/** A key press: down then up. */
export function encodeKey(key: KeyName): Buffer {
  return Buffer.concat([encodeKeycode(0, KEYCODES[key]), encodeKeycode(1, KEYCODES[key])]);
}

/** Text cut to TEXT_MAX characters and at most TEXT_MAX UTF-8 bytes (on a character boundary), without control characters. */
export function cleanText(text: string): string {
  let t = [...text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')].slice(0, TEXT_MAX).join('');
  while (Buffer.byteLength(t, 'utf8') > TEXT_MAX) t = [...t].slice(0, -1).join('');
  return t;
}
/** INJECT_TEXT (type 1): 4-byte length + UTF-8. */
export function encodeText(text: string): Buffer {
  const s = Buffer.from(cleanText(text), 'utf8');
  const b = Buffer.alloc(5 + s.length);
  b[0] = 1;
  b.writeUInt32BE(s.length, 1);
  s.copy(b, 5);
  return b;
}

function writePosition(b: Buffer, at: number, x: number, y: number, w: number, h: number) {
  b.writeInt32BE(x, at);
  b.writeInt32BE(y, at + 4);
  b.writeUInt16BE(w, at + 8);
  b.writeUInt16BE(h, at + 10);
}

/**
 * INJECT_TOUCH_EVENT (type 2), as a mouse (pointer id -1): action, pointer id, position (x, y, screen width, height:
 * the video size, or the phone ignores it), pressure (0xffff pressed, 0 up), action button (primary on down/up),
 * buttons (primary while pressed). 32 bytes.
 */
export function encodeTouch(action: TouchAction, x: number, y: number, w: number, h: number): Buffer {
  const b = Buffer.alloc(32);
  b[0] = 2;
  b[1] = TOUCH_ACTION[action];
  b.writeBigInt64BE(-1n, 2);
  writePosition(b, 10, x, y, w, h);
  b.writeUInt16BE(action === 'up' ? 0 : 0xffff, 22);
  b.writeInt32BE(action === 'move' ? 0 : 1, 24);
  b.writeInt32BE(action === 'up' ? 0 : 1, 28);
  return b;
}

/** scrcpy's sc_float_to_i16fp of v/16 (the range [-16, 16] carried as [-1, 1]). */
function scrollFp(v: number): number {
  const f = Math.max(-1, Math.min(1, v / 16));
  const i = Math.trunc(f * 0x8000);
  return i >= 0x7fff ? 0x7fff : i;
}
/** INJECT_SCROLL_EVENT (type 3): position, horizontal and vertical scroll (16-bit fixed point), buttons. 21 bytes. */
export function encodeScroll(x: number, y: number, w: number, h: number, dx: number, dy: number): Buffer {
  const b = Buffer.alloc(21);
  b[0] = 3;
  writePosition(b, 1, x, y, w, h);
  b.writeInt16BE(scrollFp(dx), 13);
  b.writeInt16BE(scrollFp(dy), 15);
  return b; // buttons 0
}

/** RESET_VIDEO (type 17): the phone restarts its encoder, so a config packet and a key frame follow at once. */
export const RESET_VIDEO = Buffer.from([17]);

/**
 * What a window sent → the control bytes, or null when it is not a valid message. Everything from the browser is
 * checked and clamped to the current video size.
 */
export function controlFromViewer(m: unknown, w: number, h: number): { bytes: Buffer; touch?: { action: TouchAction; x: number; y: number } } | null {
  if (!m || typeof m !== 'object') return null;
  const o = m as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const px = (v: unknown, max: number) => { const n = num(v); return n === null ? null : Math.max(0, Math.min(max - 1, Math.round(n))); };
  if (w < 1 || h < 1 || w > 0xffff || h > 0xffff) return null;
  if (o.t === 'touch') {
    if (o.action !== 'down' && o.action !== 'move' && o.action !== 'up') return null;
    const x = px(o.x, w), y = px(o.y, h);
    if (x === null || y === null) return null;
    return { bytes: encodeTouch(o.action, x, y, w, h), touch: { action: o.action, x, y } };
  }
  if (o.t === 'scroll') {
    const x = px(o.x, w), y = px(o.y, h);
    const dx = num(o.dx) ?? 0, dy = num(o.dy) ?? 0;
    if (x === null || y === null || (dx === 0 && dy === 0)) return null;
    return { bytes: encodeScroll(x, y, w, h, Math.max(-16, Math.min(16, dx)), Math.max(-16, Math.min(16, dy))) };
  }
  if (o.t === 'key') {
    if (typeof o.key !== 'string' || !Object.hasOwn(KEYCODES, o.key)) return null;
    return { bytes: encodeKey(o.key as KeyName) };
  }
  if (o.t === 'text') {
    if (typeof o.text !== 'string' || o.text.length > TEXT_MAX * 2) return null;
    const t = cleanText(o.text);
    return t ? { bytes: encodeText(t) } : null;
  }
  return null;
}

/* ---------------- starting the scrcpy server on a device ---------------- */

/** A running scrcpy server: its sockets (header already read) and how to stop it. */
export interface MirrorLink {
  name: string;
  width: number;
  height: number;
  /** Video bytes already read past the codec meta (the start of the first packet). */
  rest: Buffer;
  /** Paused; the hub resumes it once it listens. 'close' = the stream ended. */
  video: Duplex;
  control: Duplex;
  /** Close the sockets, end the adb shell, remove the forward. */
  stop(): Promise<void>;
}
/** `signal` aborts: stop now (the last viewer left while it started, or shutdown). See ScrcpyOptions.signal. */
export type MirrorStarter = (serial: string, signal?: AbortSignal) => Promise<MirrorLink>;

export interface ScrcpyOptions {
  jar?: string;
  sha256?: string;
  /** How long the server may take to listen and send its header. */
  connectTimeoutMs?: number;
  /**
   * Aborted = stop at once, without waiting for the start to finish or the adb shell to end by itself: a start in
   * progress rejects (the adb shell killed, the forward removed), and a running link's adb shell is killed so its
   * stop() is quick. The unit runs with KillMode=process, so an adb child still running when CodeWorks exits would be
   * left behind with its device-side server and forward.
   */
  signal?: AbortSignal;
}

/** A random scid: 31 bits (the server parses it as a signed int), 8 hex digits. */
export function randomScid(): string {
  return (crypto.randomBytes(4).readUInt32BE(0) & 0x7fffffff).toString(16).padStart(8, '0');
}

/** The adb shell argument array that starts the server: constants and the scid only. */
export function serverArgs(serial: string, scid: string): string[] {
  if (!SERIAL_RE.test(serial) || !/^[0-9a-f]{8}$/.test(scid)) throw new MirrorError('bad serial or scid');
  return ['-s', serial, 'shell', `CLASSPATH=${DEVICE_JAR}`, 'app_process', '/', 'com.genymobile.scrcpy.Server', SCRCPY_VERSION, `scid=${scid}`, ...SERVER_ARGS];
}

/** Read exactly n bytes (after `have`), then pause the socket. Rejects on close, error or timeout. */
function readBytes(sock: net.Socket, n: number, timeoutMs: number, have: Buffer = Buffer.alloc(0)): Promise<{ data: Buffer; rest: Buffer }> {
  return new Promise((resolve, reject) => {
    let buf: Buffer = have;
    const done = (err: Error | null) => {
      clearTimeout(timer);
      sock.off('data', onData); sock.off('close', onClose); sock.off('error', onError);
      if (err) return reject(err);
      sock.pause();
      resolve({ data: buf.subarray(0, n), rest: buf.subarray(n) });
    };
    const onData = (b: Buffer) => { buf = Buffer.concat([buf, b]); if (buf.length >= n) done(null); };
    const onClose = () => done(new MirrorError('closed'));
    const onError = (e: Error) => done(e);
    const timer = setTimeout(() => done(new MirrorError('timed out')), timeoutMs);
    sock.on('data', onData); sock.on('close', onClose); sock.on('error', onError);
    if (buf.length >= n) { done(null); return; }
    sock.resume();
  });
}

function connect(port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host: '127.0.0.1', port });
    // Once connected, an error (a reset) must never go unheard: with no listener it would take CodeWorks down. Whoever
    // reads the socket sees the 'close' that follows.
    s.once('connect', () => { s.off('error', reject); s.on('error', () => undefined); resolve(s); });
    s.once('error', reject);
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function waitExit(child: ChildProcess, ms: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const t = setTimeout(() => { child.off('exit', on); resolve(false); }, ms);
    const on = () => { clearTimeout(t); resolve(true); };
    child.once('exit', on);
  });
}

/**
 * Start the official scrcpy server on this device and connect to it: check the jar, push it, start it with adb shell,
 * forward a local port to its socket, connect the video socket (retrying until the dummy byte arrives: adb accepts
 * at once even while nothing listens on the phone), then the control socket, then read the device name and the codec
 * meta from the video socket (the server sends them only once both sockets are connected).
 */
export async function startScrcpy(serial: string, o: ScrcpyOptions = {}): Promise<MirrorLink> {
  if (!SERIAL_RE.test(serial)) throw new MirrorError('bad serial');
  const signal = o.signal;
  const stoppedErr = () => new MirrorError('The live screen was stopped while it started.');
  if (signal?.aborted) throw stoppedErr();
  const jar = o.jar ?? SCRCPY_JAR;
  let bytes: Buffer;
  try { bytes = await fs.promises.readFile(jar); } catch { throw new MirrorError(`The screen server file is missing (${jar}).`); }
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== (o.sha256 ?? SCRCPY_SHA256)) {
    throw new MirrorError('The screen server file does not match the official scrcpy release, so CodeWorks will not send it to the phone.');
  }
  // Push the bytes that were checked (a private copy), not whatever the path holds a moment later.
  const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cw-scrcpy-'));
  try {
    const copy = path.join(tmp, 'scrcpy-server.jar');
    await fs.promises.writeFile(copy, bytes, { mode: 0o600 });
    const r = await adb(['-s', serial, 'push', copy, DEVICE_JAR], { timeoutMs: 30_000 });
    if (r.code !== 0) throw new MirrorError(`Could not copy the screen server to the phone: ${flatText(r.stderr || r.stdout, 200) || 'adb push failed'}`);
  } finally { await fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => undefined); }
  if (signal?.aborted) throw stoppedErr(); // nothing started on the phone yet

  const scid = randomScid();
  const child = adbSpawn(serverArgs(serial, scid));
  // The server's own words (INFO / ERROR lines), for a plain error message.
  const said: string[] = [];
  let carry = '';
  const hear = (b: Buffer) => {
    const parts = (carry + b.toString('utf8')).split('\n');
    carry = (parts.pop() ?? '').slice(0, 2000);
    for (const p of parts) { const l = flatText(p, 300); if (l) { said.push(l); if (said.length > 30) said.shift(); } }
  };
  child.stdout!.on('data', hear);
  child.stderr!.on('data', hear);
  let exited = false;
  child.on('exit', () => { exited = true; });
  child.on('error', () => { exited = true; });
  const why = () => said.filter((l) => /ERROR|Exception|Error:/.test(l)).slice(-2).join(' ') || said.slice(-1)[0] || '';

  let port = 0;
  let video: net.Socket | null = null;
  let control: net.Socket | null = null;
  /** A video connection still waiting for its dummy byte. */
  let trying: net.Socket | null = null;
  // Stopped while starting or running: close the sockets (a pending read rejects) and kill the adb shell now.
  const onAbort = () => {
    trying?.destroy(); video?.destroy(); control?.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  const aborted = () => signal?.aborted === true;
  const cleanup = async () => {
    video?.destroy();
    control?.destroy();
    if (aborted()) child.kill('SIGKILL'); // no grace when stopped this way: shutdown has seconds, not minutes
    else if (!(await waitExit(child, 2000))) child.kill('SIGTERM');
    // After SIGKILL, wait (up to 2 s) for the exit too, so stop() and a failed start normally return with the adb shell
    // reaped (a start that failed before the forward has no forward-remove round trip to give it that time). Not when
    // stopped for shutdown: that has 4 s in all (ws.ts preClose).
    if (!(await waitExit(child, 1000))) { child.kill('SIGKILL'); if (!aborted()) await waitExit(child, 2000); }
    if (port) await adb(['-s', serial, 'forward', '--remove', `tcp:${port}`], { timeoutMs: aborted() ? 2000 : 5000 }).catch(() => undefined);
    signal?.removeEventListener('abort', onAbort);
  };
  try {
    const f = await adb(['-s', serial, 'forward', 'tcp:0', `localabstract:scrcpy_${scid}`], { timeoutMs: 10_000 });
    const p = Number(f.stdout.trim());
    if (f.code !== 0 || !Number.isInteger(p) || p < 1 || p > 65535) throw new MirrorError(`adb could not forward a port to the screen server: ${flatText(f.stderr || f.stdout, 200)}`);
    port = p;
    const deadline = Date.now() + (o.connectTimeoutMs ?? 10_000);
    let rest: Buffer = Buffer.alloc(0);
    for (;;) {
      if (aborted()) throw stoppedErr();
      if (exited) throw new MirrorError(`The screen server stopped on the phone${why() ? `: ${why()}` : '.'}`);
      if (Date.now() > deadline) throw new MirrorError('The screen server did not answer in time.');
      const s = await connect(port).catch(() => null);
      if (s) {
        if (aborted()) { s.destroy(); throw stoppedErr(); }
        trying = s;
        const got = await readBytes(s, 1, Math.max(100, deadline - Date.now())).catch(() => null);
        trying = null;
        if (got && !aborted()) { video = s; rest = got.rest; break; }
        s.destroy();
      }
      await sleep(100);
    }
    control = await connect(port);
    control.on('error', () => undefined);
    if (aborted()) throw stoppedErr();
    const head = await readBytes(video, 64 + 12, Math.max(1000, deadline - Date.now()), rest).catch((e: Error) => {
      throw new MirrorError(exited ? `The screen server stopped on the phone${why() ? `: ${why()}` : '.'}` : `The screen server sent no picture (${e.message}).`);
    });
    const raw = head.data.subarray(0, 64);
    const name = flatText(raw.subarray(0, raw.indexOf(0) >= 0 ? raw.indexOf(0) : 64).toString('utf8'), 64);
    const codec = head.data.readUInt32BE(64);
    const width = head.data.readUInt32BE(68);
    const height = head.data.readUInt32BE(72);
    if (codec !== CODEC_H264) throw new MirrorError(`The phone could not start its screen encoder${why() ? `: ${why()}` : '.'}`);
    if (!width || !height || width > 16384 || height > 16384) throw new MirrorError('The screen server sent a bad picture size.');
    if (aborted()) throw stoppedErr();
    const v = video, c = control;
    v.on('error', () => undefined);
    // The server gone (the phone disconnected, adb ended): close the sockets so the hub sees the end.
    child.on('exit', () => { v.destroy(); c.destroy(); });
    let stopping: Promise<void> | null = null;
    return { name, width, height, rest: head.rest, video: v, control: c, stop: () => (stopping ??= cleanup()) };
  } catch (e) {
    await cleanup();
    if (aborted()) throw stoppedErr();
    throw e instanceof MirrorError ? e : new MirrorError(`The live screen could not start: ${(e as Error).message}`);
  }
}

/* ---------------- the shared streams ---------------- */

interface Viewer {
  ws: WebSocket;
  /** Skip non-key frames until the next key frame (just joined, or frames were dropped). */
  waitingKey: boolean;
  /** Ask the phone for a key frame once this viewer has drained. */
  wantReset: boolean;
  /** The config packet this viewer last got (a key frame needs the config before it). */
  config?: Buffer;
  down: { x: number; y: number } | null;
  overSince?: number;
  /** Bytes handed to this viewer's socket, and how many of them had left it at the last heartbeat (moving()). */
  bytes: number;
  outAtBeat?: number;
}

interface Stream {
  serial: string;
  state: 'starting' | 'live' | 'stopping';
  viewers: Map<WebSocket, Viewer>;
  ready: Promise<MirrorLink | null>;
  link?: MirrorLink;
  parser: PacketParser;
  meta?: { name: string; width: number; height: number };
  lastConfig?: Buffer;
  idle?: ReturnType<typeof setTimeout>;
  lastReset: number;
  resetTimer?: ReturnType<typeof setTimeout>;
  stopped?: Promise<void>;
  /** Aborted when it is stopped while still starting, or on shutdown: the server is ended at once (ScrcpyOptions.signal). */
  abort: AbortController;
}

const sendJson = (ws: WebSocket, msg: unknown) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); };
const closeWs = (ws: WebSocket, code: number, reason: string) => { try { ws.close(code, reason.slice(0, 120)); } catch { /* gone */ } };

export interface MirrorHubOptions { idleMs?: number; stallMs?: number; resetEveryMs?: number }

export class MirrorHub {
  private streams = new Map<string, Stream>();
  /** Streams being stopped: a new one for the same device waits for it (never two servers per device). */
  private stopping = new Map<string, Promise<void>>();
  /** Streams stopped whose server has not ended yet (shutdown cuts their grace short). */
  private ending = new Set<Stream>();
  private idleMs: number;
  private stallMs: number;
  private resetEveryMs: number;

  constructor(private starter: MirrorStarter = (serial, signal) => startScrcpy(serial, { signal }), o: MirrorHubOptions = {}) {
    this.idleMs = o.idleMs ?? 10_000;
    this.stallMs = o.stallMs ?? 60_000;
    this.resetEveryMs = o.resetEveryMs ?? 1000;
  }

  attach(ws: WebSocket, serial: string): void {
    const s = this.streams.get(serial) ?? this.open(serial);
    if (s.idle) { clearTimeout(s.idle); s.idle = undefined; }
    const v: Viewer = { ws, waitingKey: true, wantReset: false, down: null, bytes: 0 };
    s.viewers.set(ws, v);
    if (s.state === 'live') this.welcome(s, v, true);
    ws.on('message', (raw, isBinary) => { if (!isBinary) this.fromViewer(s, v, String(raw)); });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => this.detach(s, v));
  }

  private open(serial: string): Stream {
    const prev = this.stopping.get(serial) ?? Promise.resolve();
    const s: Stream = { serial, state: 'starting', viewers: new Map(), ready: Promise.resolve(null), parser: new PacketParser(), lastReset: 0, abort: new AbortController() };
    this.streams.set(serial, s);
    s.ready = prev.then(() => {
      if (s.state !== 'starting') return null; // stopped while the previous server ended: never started
      return this.starter(serial, s.abort.signal);
    }).then((link) => {
      if (!link) return null;
      if (s.state !== 'starting') return link.stop().then(() => null); // stopped while it started
      this.live(s, link);
      return link;
    }, (e: unknown) => {
      if (s.state === 'starting') this.stop(s, e instanceof MirrorError ? e.message : `The live screen could not start: ${(e as Error)?.message ?? e}`, 4500);
      return null;
    });
    return s;
  }

  private live(s: Stream, link: MirrorLink) {
    s.link = link;
    s.state = 'live';
    s.meta = { name: link.name, width: link.width, height: link.height };
    link.control.on('data', () => undefined); // device messages (clipboard): not used, drained
    link.control.on('error', () => undefined);
    link.video.on('error', () => undefined);
    link.video.on('close', () => { if (s.state === 'live') this.stop(s, 'The phone stopped sending its screen (it may have disconnected).'); });
    for (const v of s.viewers.values()) this.welcome(s, v, false);
    link.video.on('data', (b: Buffer) => this.video(s, b));
    if (link.rest.length) this.video(s, link.rest);
    link.video.resume();
  }

  /** A viewer's first messages: the size, then the last config; it waits for a key frame (asked for if it joined late). */
  private welcome(s: Stream, v: Viewer, late: boolean) {
    sendJson(v.ws, { t: 'meta', ...s.meta });
    if (s.lastConfig && v.ws.readyState === WebSocket.OPEN) { this.put(v, s.lastConfig); v.config = s.lastConfig; }
    v.waitingKey = true;
    if (late) this.requestReset(s);
  }

  private video(s: Stream, b: Buffer) {
    if (s.state !== 'live') return;
    let packets: VideoPacket[];
    try { packets = s.parser.push(b); } catch (e) { this.stop(s, `The screen stream broke: ${(e as Error).message}.`, 4500); return; }
    for (const p of packets) {
      if (p.config) {
        const size = configSize(p.frame.subarray(9));
        if (size && s.meta && (size.width !== s.meta.width || size.height !== s.meta.height)) {
          s.meta = { ...s.meta, ...size };
          for (const v of s.viewers.values()) sendJson(v.ws, { t: 'meta', ...s.meta });
        }
        s.lastConfig = p.frame;
      }
      const now = Date.now();
      for (const v of [...s.viewers.values()]) this.deliver(s, v, p, now);
    }
  }

  private deliver(s: Stream, v: Viewer, p: VideoPacket, now: number) {
    const ws = v.ws;
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount >= MIRROR_BUFFER_CAP) {
      // Full (a slow link, a busy tab): skip, and pick up again at a key frame (sent with the latest config first, so
      // a config skipped here, a rotation's new size, is never missed).
      v.waitingKey = true;
      v.wantReset = true;
      v.overSince ??= now;
      if (now - v.overSince >= this.stallMs) { try { ws.terminate(); } catch { /* gone */ } }
      return;
    }
    v.overSince = undefined;
    if (p.config) { this.put(v, p.frame); v.config = p.frame; return; }
    if (v.waitingKey) {
      if (!p.key) {
        if (v.wantReset) { v.wantReset = false; this.requestReset(s); }
        return;
      }
      if (s.lastConfig && v.config !== s.lastConfig) { this.put(v, s.lastConfig); v.config = s.lastConfig; }
      v.waitingKey = false;
      v.wantReset = false;
    }
    this.put(v, p.frame);
  }

  /** A binary frame to one viewer, counted for moving(). */
  private put(v: Viewer, b: Buffer) {
    v.ws.send(b);
    v.bytes += b.length;
  }

  /**
   * For the heartbeat (ws.ts heartbeat()), asked once per beat for every live-screen socket: true when video is still
   * queued for this window and some of it went out since the last beat. Its pong waits behind that video, so a missed
   * pong there is a slow link, not a dead one. A queue that stops moving answers false (a dead link is cut off at the
   * next beat as before), and a queue held full for stallMs is ended by deliver().
   */
  moving(ws: WebSocket): boolean {
    let v: Viewer | undefined;
    for (const s of this.streams.values()) { v = s.viewers.get(ws); if (v) break; }
    if (!v) return false;
    const queued = ws.bufferedAmount;
    const out = v.bytes - queued; // what has left CodeWorks for the network (frame headers aside)
    const before = v.outAtBeat;
    v.outAtBeat = out;
    return queued > 0 && before !== undefined && out > before;
  }

  /** Ask the phone for a new config + key frame, at most once per resetEveryMs (a later ask is folded into one). */
  private requestReset(s: Stream) {
    if (s.state !== 'live' || !s.link || s.resetTimer) return;
    const wait = s.lastReset + this.resetEveryMs - Date.now();
    const go = () => {
      s.resetTimer = undefined;
      if (s.state !== 'live' || !s.link) return;
      s.lastReset = Date.now();
      s.link.control.write(RESET_VIDEO);
    };
    if (wait <= 0) go(); else s.resetTimer = setTimeout(go, wait);
  }

  private fromViewer(s: Stream, v: Viewer, raw: string) {
    if (s.state !== 'live' || !s.link || !s.meta) return;
    let m: unknown;
    try { m = JSON.parse(raw); } catch { return; }
    // { t:'reset' }: the window couldn't decode the picture. It waits for a key frame (deltas are skipped, the latest
    // config goes first), and the phone is asked for one: rate-limited, so a window can't flood the encoder.
    if (m && typeof m === 'object' && (m as { t?: unknown }).t === 'reset') { v.waitingKey = true; this.requestReset(s); return; }
    const c = controlFromViewer(m, s.meta.width, s.meta.height);
    if (!c) return;
    if (c.touch) {
      // A move or up without a down (a press that began outside the picture) is not sent.
      if (c.touch.action !== 'down' && !v.down) return;
      v.down = c.touch.action === 'up' ? null : { x: c.touch.x, y: c.touch.y };
    }
    s.link.control.write(c.bytes);
  }

  private detach(s: Stream, v: Viewer) {
    if (s.viewers.get(v.ws) !== v) return;
    s.viewers.delete(v.ws);
    // A window closed mid-press: let go, or the phone keeps the finger down.
    // (Clamped: the picture may have rotated since the press, and the phone ignores a point outside it.)
    if (v.down && s.state === 'live' && s.link && s.meta) {
      const { width: w, height: h } = s.meta;
      s.link.control.write(encodeTouch('up', Math.min(v.down.x, w - 1), Math.min(v.down.y, h - 1), w, h));
    }
    v.down = null;
    if (!s.viewers.size && s.state !== 'stopping' && !s.idle) {
      s.idle = setTimeout(() => { s.idle = undefined; if (!s.viewers.size) this.stop(s, null); }, this.idleMs);
    }
  }

  /** Stop a stream: tell its viewers why (if there is a why), close them, stop the server. */
  private stop(s: Stream, why: string | null, code = 4000): Promise<void> {
    if (s.stopped) return s.stopped;
    const starting = s.state === 'starting';
    s.state = 'stopping';
    if (s.idle) clearTimeout(s.idle);
    if (s.resetTimer) clearTimeout(s.resetTimer);
    if (this.streams.get(s.serial) === s) this.streams.delete(s.serial);
    for (const v of s.viewers.values()) {
      if (why) sendJson(v.ws, { t: 'error', message: why });
      closeWs(v.ws, why ? code : 1000, why ?? 'live screen stopped');
    }
    s.viewers.clear();
    // Still starting: end the start now (adb shell killed, forward removed) rather than wait for it to finish first.
    if (starting) s.abort.abort();
    const p = s.ready.then((link) => link?.stop()).catch(() => undefined).then(() => undefined);
    s.stopped = p;
    this.stopping.set(s.serial, p);
    this.ending.add(s);
    void p.then(() => {
      this.ending.delete(s);
      if (this.stopping.get(s.serial) === p) this.stopping.delete(s.serial);
    });
    return p;
  }

  /** The device list changed: stop the streams of devices that are gone or no longer online. */
  devices(list: Device[]): void {
    for (const s of [...this.streams.values()]) {
      if (!list.some((d) => d.serial === s.serial && d.state === 'device')) void this.stop(s, 'The phone disconnected.');
    }
  }

  /** Shutdown: every stream stopped, every server ended. */
  async stopAll(): Promise<void> {
    const waits = [...this.streams.values()].map((s) => this.stop(s, 'CodeWorks is restarting.'));
    // No grace on shutdown: every server, starting, live or already ending, is ended at once, so it all fits in the
    // few seconds preClose gives it (an adb child left running when the service exits is orphaned: KillMode=process).
    for (const s of this.ending) s.abort.abort();
    await Promise.all([...waits, ...this.stopping.values()]);
  }

  viewers(serial: string): number { return this.streams.get(serial)?.viewers.size ?? 0; }
  running(serial: string): boolean { return this.streams.has(serial); }
}

const hubs = new WeakMap<object, MirrorHub>();
/** The hub for this CodeWorks (tests pass a fake starter on the first call). */
export function mirrorHub(ctx: object, starter?: MirrorStarter, o?: MirrorHubOptions): MirrorHub {
  let h = hubs.get(ctx);
  if (!h) { h = new MirrorHub(starter, o); hubs.set(ctx, h); }
  return h;
}
