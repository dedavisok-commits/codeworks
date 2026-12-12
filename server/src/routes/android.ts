import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Ctx } from '../ctx.js';
import { adb, adbPath, PAIR_CODE_RE, privateIPv4, SERIAL_RE, validPort, type Device } from '../services/android/adb.js';
import { androidDevices, deviceDetails } from '../services/android/devices.js';
import { connect, pairWithCode, QrPairing } from '../services/android/pairing.js';
import { MEDIA_NAME, Recorder, screenshot } from '../services/android/media.js';
import { testPhones } from '../services/android/testPhones.js';
import { uploadDirFor } from './v2.js';
import { boxOfView, notOnBoxes } from '../services/remote/sessionBox.js';
import { profile } from '../profile/index.js';
import { onFeatureChange } from '../features/loader.js';

/**
 * Android tools: the Phone window's API. Pair a phone over Wireless debugging (code or QR), see
 * it, switch debugging off and disconnect, list its apps, and take screenshots and recordings into the session's
 * project. Generic: any phone, any app. Every adb call goes through services/android/adb.ts (no shell, refused
 * commands that would disturb the shared adb server).
 */

const bad = (msg: string, statusCode = 400) => Object.assign(new Error(msg), { statusCode });
/** A phone adb auto-connected over mDNS (QR pairing): its serial is the service name, adb-<guid>._adb-tls-connect._tcp. */
const MDNS_SERIAL = /\._adb-tls-connect\._tcp/;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const num = (v: unknown) => (typeof v === 'string' && /^\d{1,5}$/.test(v) ? Number(v) : v);

export default async function androidRoutes(app: FastifyInstance, ctx: Ctx) {
  const devs = androidDevices(ctx);
  const qr = new QrPairing(devs);
  const recorder = new Recorder();
  // Android tools switched off (Settings › Features): a recording under way ends and its file leaves the phone, as at a
  // restart; its Stop button's route answers the feature-off 404 from then on, so nobody could stop it otherwise.
  const stopSwitchWatch = onFeatureChange((id, on) => {
    if (id === 'android-tools' && !on) void recorder.stopAll().catch(() => undefined);
  });
  // A restart or deploy mid-recording: end it and remove its file from the phone, not leave screenrecord running.
  app.addHook('preClose', () => { stopSwitchWatch(); return recorder.stopAll(); });

  /** A serial that adb lists right now, or a 400/404. */
  const device = async (serial: unknown): Promise<Device> => {
    if (typeof serial !== 'string' || !SERIAL_RE.test(serial)) throw bad('Bad device');
    const d = await devs.find(serial);
    if (!d) throw bad('That phone is not connected.', 404);
    return d;
  };
  const online = async (serial: unknown): Promise<Device> => {
    const d = await device(serial);
    if (d.state !== 'device') throw bad(`That phone is ${d.state}.`, 409);
    return d;
  };
  /**
   * The session's uploads folder, as /api/browser/shot uses (routes/v2.ts uploadDirFor): its project's (always the
   * project folder), or a folder session's own; 409 for a session that is neither.
   */
  const uploadsOf = (session: unknown): string => {
    if (typeof session !== 'string' || !session || session.length > 80) throw bad('Unknown session', 404);
    const view = ctx.sessions.get(session);
    if (!view?.cwd) throw bad('Unknown session', 404);
    return uploadDirFor(ctx, view);
  };

  /**
   * A session on another box: refused at once (409, "Not available for sessions on other boxes yet"), before the phone is
   * asked anything. Its screenshots and recordings would land in this server's folder of the box's path, where Claude on
   * the box can't see them (uploadDirFor refuses it too).
   */
  const notForBoxSession = (session: unknown) => {
    const box = typeof session === 'string' && session ? boxOfView(ctx.sessions.get(session)) : undefined;
    if (box) throw notOnBoxes(box);
  };

  app.get('/api/android', async () => {
    const v = await adb(['version'], { timeoutMs: 5000 }).catch(() => null);
    const ok = !!v && v.code === 0;
    const version = ok ? (/Version ([\w.-]+)/.exec(v!.stdout)?.[1] ?? /version ([\d.]+)/i.exec(v!.stdout)?.[1] ?? null) : null;
    let mdns = false;
    if (ok) {
      const m = await adb(['mdns', 'check'], { timeoutMs: 5000 }).catch(() => null);
      mdns = !!m && m.code === 0 && /mdns daemon version/i.test(m.stdout) && !/unavailable|error/i.test(m.stdout + m.stderr);
    }
    return { adb: { path: adbPath(), ok, version }, devices: await devs.refresh(), mdns };
  });

  app.get('/api/android/devices/:serial', async (req) => {
    const d = await online((req.params as { serial: string }).serial);
    return { ...d, ...(await deviceDetails(d.serial)) };
  });

  app.post('/api/android/pair', async (req) => {
    const b = (req.body ?? {}) as { host?: unknown; port?: unknown; code?: unknown; connectPort?: unknown };
    if (!privateIPv4(b.host)) throw bad(`The IP address must be a local network address (like ${profile().lanExample}).`);
    if (!validPort(b.port)) throw bad('The pairing port must be 1-65535.');
    const code = typeof b.code === 'string' ? b.code.trim() : typeof b.code === 'number' ? String(b.code).padStart(6, '0') : '';
    if (!PAIR_CODE_RE.test(code)) throw bad('The pairing code is 6 digits.');
    const hasConnect = b.connectPort !== undefined && b.connectPort !== null && b.connectPort !== '';
    if (hasConnect && !validPort(b.connectPort)) throw bad('The connect port must be 1-65535.');
    return pairWithCode(devs, b.host, Number(num(b.port)), code, hasConnect ? Number(num(b.connectPort)) : undefined);
  });

  app.post('/api/android/qr', async () => qr.start());

  app.get('/api/android/qr/:id', async (req) => {
    const id = (req.params as { id: string }).id;
    const s = /^[\w-]{1,64}$/.test(id) ? qr.get(id) : null;
    if (!s) throw bad('That QR code is gone. Make a new one.', 404);
    return s;
  });

  app.post('/api/android/connect', async (req) => {
    const b = (req.body ?? {}) as { host?: unknown; port?: unknown };
    if (!privateIPv4(b.host)) throw bad(`The IP address must be a local network address (like ${profile().lanExample}).`);
    if (!validPort(b.port)) throw bad('The port must be 1-65535.');
    const r = await connect(b.host, Number(num(b.port)));
    return { ...r, devices: await devs.refresh() };
  });

  app.post('/api/android/disconnect', async (req) => {
    const b = (req.body ?? {}) as { serial?: unknown; turnOff?: unknown };
    const d = await device(b.serial);
    // A QR-paired phone carries its mDNS name as its serial. `adb disconnect` takes HOST[:PORT], so it can't drop that
    // transport by name ("no such device"), and adb's mDNS auto-connect would bring the phone straight back anyway.
    const mdns = MDNS_SERIAL.test(d.serial);
    if (mdns && b.turnOff !== true) {
      return { ok: false, message: "This phone connected by QR code, so adb can't disconnect it by name, and it would reconnect by itself anyway. Use 'Turn off debugging & disconnect', or switch Wireless debugging off on the phone.", devices: await devs.refresh() };
    }
    const notes: string[] = [];
    let turnedOff: boolean | undefined;
    if (b.turnOff === true) {
      if (d.state !== 'device') { turnedOff = false; notes.push(`Could not switch Wireless debugging off: the phone is ${d.state}. Switch it off on the phone.`); }
      else {
        const r = await adb(['-s', d.serial, 'shell', 'settings', 'put', 'global', 'adb_wifi_enabled', '0'], { timeoutMs: 8000 }).catch((e: Error) => ({ code: null, stdout: '', stderr: e.message, timedOut: false }));
        turnedOff = r.code === 0 && !/error|exception|denied/i.test(r.stderr + r.stdout);
        notes.push(turnedOff ? 'Wireless debugging is switched off on the phone.'
          : `Could not switch Wireless debugging off${(r.stderr || r.stdout).trim() ? ` (${(r.stderr || r.stdout).trim().slice(0, 160)})` : ''}. Switch it off on the phone.`);
      }
    }
    // An mDNS phone switched off above drops off by itself (see the wait below).
    if (d.wireless && !mdns) {
      const r = await adb(['disconnect', d.serial], { timeoutMs: 8000 });
      const out = (r.stdout + r.stderr).trim();
      if (!/^disconnected /im.test(out) && !turnedOff) notes.push(out ? `adb: ${out.slice(0, 160)}` : 'adb did not confirm the disconnect.');
    } else if (!d.wireless) notes.push('This phone is connected by USB: unplug the cable to disconnect it.');
    let devices = await devs.refresh();
    let gone = !devices.some((x) => x.serial === d.serial);
    // With debugging switched off the phone leaves on its own, a moment later: wait up to 3 s for it before answering.
    for (let i = 0; !gone && turnedOff && d.wireless && i < 12; i++) {
      await sleep(250);
      devices = await devs.refresh();
      gone = !devices.some((x) => x.serial === d.serial);
    }
    return { ok: gone, message: [gone ? 'Disconnected.' : 'The phone is still listed.', ...notes].join(' '), ...(turnedOff === undefined ? {} : { turnedOff }), devices };
  });

  /**
   * Mark or unmark this phone as the test phone: by who it is (its serial number, or the AVD of
   * an emulator), read live. Marking only by USB (409 over Wi-Fi: the daily phone uses Wi-Fi, see testPhones.ts for the
   * other 409s); unmarking works over any connection. Writes ~/android/test-phones.json for the app sessions, then
   * sends everyone the device list.
   */
  app.post('/api/android/devices/:serial/test-phone', async (req) => {
    const b = (req.body ?? {}) as { on?: unknown };
    if (typeof b.on !== 'boolean') throw bad('Say on: true or on: false.');
    const d = await online((req.params as { serial: string }).serial);
    const r = await testPhones(ctx).set(d, b.on);
    const devices = await devs.rebroadcast();
    return { ok: true, serial: d.serial, phoneId: r.phoneId, model: r.model, manufacturer: r.manufacturer, testPhone: r.testPhone, devices };
  });

  app.get('/api/android/devices/:serial/packages', async (req) => {
    const d = await online((req.params as { serial: string }).serial);
    const r = await adb(['-s', d.serial, 'shell', 'pm', 'list', 'packages', '-3'], { timeoutMs: 15_000 });
    if (r.code !== 0) throw bad(`Could not list the apps${r.stderr.trim() ? `: ${r.stderr.trim().slice(0, 160)}` : '.'}`, 502);
    const packages = [...new Set(r.stdout.split('\n').map((l) => /^package:([A-Za-z]\w*(?:\.[A-Za-z_]\w*)+)\s*$/.exec(l.trim())?.[1]).filter((x): x is string => !!x))].sort();
    return { packages };
  });

  app.post('/api/android/devices/:serial/screenshot', async (req) => {
    const session = ((req.body ?? {}) as { session?: unknown }).session;
    notForBoxSession(session);
    const d = await online((req.params as { serial: string }).serial);
    const dir = uploadsOf(session);
    return screenshot(d.serial, dir);
  });

  app.post('/api/android/devices/:serial/record/start', async (req) => {
    const session = ((req.body ?? {}) as { session?: unknown }).session;
    notForBoxSession(session);
    const d = await online((req.params as { serial: string }).serial);
    const dir = uploadsOf(session);
    return { recording: true, ...(await recorder.start(d.serial, dir)) };
  });

  /** Saved into the uploads of the project it was started for; Stop from another project's window is refused (409). */
  app.post('/api/android/devices/:serial/record/stop', async (req) => {
    const serial = (req.params as { serial: string }).serial;
    if (!SERIAL_RE.test(serial)) throw bad('Bad device');
    return recorder.stop(serial, uploadsOf(((req.body ?? {}) as { session?: unknown }).session));
  });

  /** ?session= adds `mine`: whether this window's project started the recording (others show it, but can't stop it). */
  app.get('/api/android/devices/:serial/record', async (req) => {
    const serial = (req.params as { serial: string }).serial;
    if (!SERIAL_RE.test(serial)) throw bad('Bad device');
    const session = (req.query as { session?: unknown }).session;
    let dir: string | undefined;
    if (session !== undefined) { try { dir = uploadsOf(session); } catch { /* unknown session: no `mine` */ } }
    return recorder.status(serial, dir);
  });

  /** A screenshot or recording from a session's project uploads, for the Phone window to show (ranges for <video>). */
  app.get('/api/android/media', async (req, reply) => {
    const q = req.query as { session?: unknown; name?: unknown };
    if (typeof q.name !== 'string' || !MEDIA_NAME.test(q.name)) throw bad('Bad name');
    const dir = uploadsOf(q.session);
    return sendMedia(reply, path.join(dir, q.name), req.headers.range);
  });
}

function sendMedia(reply: FastifyReply, file: string, range: string | undefined) {
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); }
  catch { throw bad('Not found', 404); }
  const st = fs.fstatSync(fd);
  if (!st.isFile()) { fs.closeSync(fd); throw bad('Not found', 404); }
  reply.header('Content-Type', file.endsWith('.png') ? 'image/png' : 'video/mp4');
  reply.header('Cache-Control', 'no-cache');
  reply.header('Accept-Ranges', 'bytes');
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (m && (m[1] || m[2]) && st.size > 0) {
    let start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]));
    let end = m[1] && m[2] ? Number(m[2]) : st.size - 1;
    end = Math.min(end, st.size - 1);
    if (start > end || start >= st.size) { fs.closeSync(fd); reply.header('Content-Range', `bytes */${st.size}`); return reply.code(416).send(); }
    start = Math.max(0, start);
    reply.code(206).header('Content-Range', `bytes ${start}-${end}/${st.size}`).header('Content-Length', end - start + 1);
    return reply.send(fs.createReadStream('', { fd, start, end }));
  }
  reply.header('Content-Length', st.size);
  return reply.send(fs.createReadStream('', { fd }));
}
