import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config.js';
import { safeEqual } from './auth.js';
import { checkPass, passOf, readAccessConfig, type AccessWhich } from './cfAccess.js';
import { cameViaApache, uidOfUser, type ViaReq } from './viaApache.js';

/**
 * The door of a clean server: how a visit reaches CodeWorks from outside the server, and the check every visit passes
 * before anything else (app.ts, ws.ts, services/previewProxy.ts, lib/personCheck.ts). Three kinds:
 *
 * - `cloudflare`: a Cloudflare Tunnel with Cloudflare Access in front (lib/cfAccess.ts checks Access's signed pass). Rented
 *   servers (no door.json, only access.json) are this, unchanged; a standalone install can be too, with the user's own
 *   Cloudflare account.
 * - `tailscale`: Apache listens only on the server's tailnet addresses (TLS from `tailscale cert`), https://<name>:743.
 * - `ssh`: Apache listens only on 127.0.0.1:743 and :744; the person's tunnel (`ssh -L 7443:127.0.0.1:743 -L
 *   7444:127.0.0.1:744`) brings them there, so the browser's address stays http://localhost:7443.
 * Apache listens on ports below 1024 (`listenPort`), which only root can take: another account on the server (a web
 * project's www-data, a session's programs) can't put a listener of its own on the door's port, not even while Apache
 * restarts, and so can't catch the visits meant for CodeWorks.
 *
 * On a private door (tailscale, ssh) three things are checked on every visit, each failing closed:
 *  1. the door stamp: Apache's door site sets `X-CW-Door` to a secret it alone holds (a root-only include; the app and the
 *     preview door each have their own) after taking away any copy the visitor sent. Only the secret's sha256 is here.
 *  2. that the connection's other end is Apache's user (lib/viaApache.ts): a program on the server that connects to
 *     CodeWorks directly has no stamp and isn't Apache.
 *  3. that the Host is the door's own host and port, so a page whose name was pointed at the server (DNS rebinding) is
 *     refused even though Apache let it in.
 * And at most once a minute: that nothing listens on the door's ports on an address the kind of door doesn't allow, and
 * that every listener there belongs to root (wideListeners). The CodeWorks password is asked after all of that, as on every door.
 *
 * The settings are /etc/codeworks/door.json (root, 0644), written by the standalone installer and never by CodeWorks, so a
 * session (the working user) can't change the door without sudo:
 *   {"mode":"tailscale"|"ssh","app":{"origin":"https://name.tailnet.ts.net:743","listenPort":743,"stampSha256":"<64 hex>"},
 *    "preview":{"origin":"https://name.tailnet.ts.net:744","listenPort":744,"stampSha256":"<64 hex>"}}   or   {"mode":"cloudflare"}
 * (ssh: "origin":"http://localhost:7443","listenPort":743, and 7444 / 744.)
 * No door.json: a rented server, `cloudflare`. A door.json that can't be read or makes no sense: every visit gets 503.
 *
 * What it can't stop (said in Help, "The door"): a session that uses sudo, a PHP page run inside Apache's own process, and in
 * ssh mode any program on the server, which reaches the loopback door as the person's tunnel does.
 */

export const DOOR_FILE = '/etc/codeworks/door.json';
export const DOOR_HEADER = 'x-cw-door';
export type DoorMode = 'cloudflare' | 'tailscale' | 'ssh';
export type PrivateMode = 'tailscale' | 'ssh';

export interface DoorSite {
  /** Scheme, host and port, no path: https://name.tailnet.ts.net:7443 or http://localhost:7443. */
  origin: string;
  /** host:port as a browser sends it in Host (lower case). */
  host: string;
  /** The port Apache listens on, on the server: below 1024 (root's only). A tailscale door's is the origin's own port; an ssh
   *  door's is where the tunnel leads (the origin's port is the person's own end of the tunnel). */
  port: number;
  /** sha256 (hex) of the stamp Apache's door site adds. */
  stampSha256: string;
}
export type Door =
  | { mode: 'cloudflare'; /** A standalone install (a door.json), not a rented server. */ standalone: boolean }
  | { mode: PrivateMode; standalone: true; app: DoorSite; preview: DoorSite };

/** The two addresses a door serves, as the preview door and the setup routes need them. */
export interface DoorSites { app: { origin: string; host: string }; preview: { origin: string; host: string } }

export type DoorResult = { ok: true; sites: DoorSites } | { ok: false; code: 401 | 403 | 503; message: string };

const DNS_NAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const HEX64 = /^[0-9a-f]{64}$/;

function site(v: unknown, mode: PrivateMode, which: string): DoorSite | string {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return `${which} must be an object`;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== 'origin' && k !== 'stampSha256' && k !== 'listenPort')) return `${which} holds something other than origin, listenPort and stampSha256`;
  if (typeof o.origin !== 'string' || typeof o.stampSha256 !== 'string') return `${which} needs an origin and a stampSha256`;
  if (typeof o.listenPort !== 'number' || !Number.isInteger(o.listenPort) || o.listenPort < 1 || o.listenPort > 1023) return `${which}.listenPort must be a port below 1024 (only root can listen there)`;
  if (!HEX64.test(o.stampSha256)) return `${which}.stampSha256 must be 64 lower-case hex digits`;
  let u: URL;
  try { u = new URL(o.origin); } catch { return `${which}.origin is not an address`; }
  if (u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return `${which}.origin must be only a scheme, a host and a port`;
  if (!/:\d+$/.test(u.host)) return `${which}.origin must name its port`;
  if (o.origin.replace(/\/$/, '') !== `${u.protocol}//${u.host}`) return `${which}.origin must be written plainly, in lower case`;
  if (mode === 'ssh') {
    if (u.protocol !== 'http:' || u.hostname !== 'localhost') return `${which}.origin must be http://localhost:<port> for an ssh door`;
  } else if (u.protocol !== 'https:' || !DNS_NAME.test(u.hostname)) return `${which}.origin must be https://<the server's tailnet name>:<port> for a tailscale door`;
  const port = Number(u.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return `${which}.origin has no usable port`;
  if (mode === 'tailscale' && port !== o.listenPort) return `${which}.listenPort must be the origin's own port for a tailscale door`;
  return { origin: `${u.protocol}//${u.host}`, host: u.host, port: o.listenPort, stampSha256: o.stampSha256 };
}

/** door.json's text, checked strictly: anything off gives a reason in plain words, never a half-made door. */
export function parseDoor(text: string): { door: Door } | { error: string } {
  let j: unknown;
  try { j = JSON.parse(text); } catch { return { error: 'door.json is not valid JSON' }; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { error: 'door.json must be an object' };
  const o = j as Record<string, unknown>;
  if (o.mode === 'cloudflare') {
    if (Object.keys(o).length !== 1) return { error: 'a cloudflare door.json holds only "mode" (its settings are access.json)' };
    return { door: { mode: 'cloudflare', standalone: true } };
  }
  if (o.mode !== 'tailscale' && o.mode !== 'ssh') return { error: 'door.json\'s mode must be tailscale, ssh or cloudflare' };
  if (Object.keys(o).some((k) => !['mode', 'app', 'preview'].includes(k))) return { error: 'door.json holds something other than mode, app and preview' };
  const app = site(o.app, o.mode, 'app');
  if (typeof app === 'string') return { error: app };
  const preview = site(o.preview, o.mode, 'preview');
  if (typeof preview === 'string') return { error: preview };
  if (app.host === preview.host) return { error: 'app and preview must have different addresses' };
  // One stamp for both would let the preview door's visits open CodeWorks itself (the rule distinct AUD tags keep for Cloudflare).
  if (app.stampSha256 === preview.stampSha256) return { error: 'app and preview must have different stamps' };
  return { door: { mode: o.mode, standalone: true, app, preview } };
}

/* ------------------------------------------------ test copies and tests ------------------------------------------------ */

/**
 * A test copy of the server (own data folder, a scratch Apache run as the coder's own user) names its own door file and
 * the user its scratch Apache runs as. Honoured only when CODEWORKS_DOOR_TEST=1, CODEWORKS_DATA_DIR is set and NODE_ENV is
 * not production (the units of a real server set it), never on a server as installed. It replaces where the settings come
 * from and whose connection counts as Apache's, never a check. Never on a server with an installed /etc/codeworks/door.json.
 */
export function doorTestEnv(env: NodeJS.ProcessEnv = process.env, installed: () => boolean = () => fs.existsSync(DOOR_FILE)): { file?: string; apacheUser?: string } {
  if (env.CODEWORKS_DOOR_TEST !== '1' || !env.CODEWORKS_DATA_DIR || env.NODE_ENV === 'production') return {};
  // A server that has a real door (an installed door.json) is never a test copy, whatever its environment says.
  if (installed()) return {};
  return { file: env.CODEWORKS_DOOR_FILE || undefined, apacheUser: env.CODEWORKS_DOOR_TEST_APACHE_USER || undefined };
}

let testDeps: { file?: string; proc?: string; apacheUser?: string; now?: () => number } = {};
/** Tests only: the door file, the /proc folder the listener check reads, and the clock. Resets what is cached. */
export function setDoorForTests(d: { file?: string; proc?: string; apacheUser?: string; now?: () => number }): void {
  if (!process.env.VITEST) throw new Error('setDoorForTests is for tests only');
  testDeps = d;
  cached = null;
  listenCache = null;
}

// Under vitest the server's real /etc file is never read: a test that sets no door file runs as a rented server.
const doorFile = () => testDeps.file ?? doorTestEnv().file ?? (process.env.VITEST ? path.join(DATA_DIR, 'door.json.none') : DOOR_FILE);
const nowMs = () => (testDeps.now ?? Date.now)();

/* ------------------------------------------------------ reading ------------------------------------------------------ */

let cached: { file: string; key: string; result: { door: Door } | { error: string } } | null = null;

/** The door this server has: door.json (read again only when it changes), or a rented server's `cloudflare` without one. */
export function readDoor(): { door: Door } | { error: string } {
  const file = doorFile();
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch (e) {
    cached = null;
    // No door.json: a rented server, whose access.json lib/cfAccess.ts checks on every visit (and refuses without).
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { door: { mode: 'cloudflare', standalone: false } };
    return { error: 'door.json cannot be read' };
  }
  const key = `${st.ino}:${st.mtimeMs}:${st.size}`;
  if (cached && cached.file === file && cached.key === key) return cached.result;
  let result: { door: Door } | { error: string };
  if (!st.isFile()) result = { error: 'door.json is not a plain file' };
  else { try { result = parseDoor(fs.readFileSync(file, 'utf8')); } catch { result = { error: 'door.json cannot be read' }; } }
  cached = { file, key, result };
  return result;
}

/** A standalone install (any door.json), as opposed to a rented server: its first account is made on the command line only. */
export function isStandalone(): boolean {
  const d = readDoor();
  return 'error' in d || d.door.standalone;
}

/** The door's addresses, or null (no door, or a cloudflare door whose access.json is missing). */
export function doorSites(): DoorSites | null {
  const d = readDoor();
  if ('error' in d) return null;
  if (d.door.mode !== 'cloudflare') return { app: { origin: d.door.app.origin, host: d.door.app.host }, preview: { origin: d.door.preview.origin, host: d.door.preview.host } };
  const c = readAccessConfig(DATA_DIR);
  if (!('config' in c)) return null;
  return { app: { origin: `https://${c.config.app.hostname}`, host: c.config.app.hostname }, preview: { origin: `https://${c.config.preview.hostname}`, host: c.config.preview.hostname } };
}

/* -------------------------------------------- what listens on the door's ports -------------------------------------------- */

/** An address from /proc/net/tcp (8 hex digits, little-endian) or tcp6 (32, four little-endian words), as text. */
export function procAddress(hex: string): string | null {
  if (/^[0-9A-F]{8}$/i.test(hex)) {
    const b = Buffer.from(hex, 'hex');
    return [b[3], b[2], b[1], b[0]].join('.');
  }
  if (/^[0-9A-F]{32}$/i.test(hex)) {
    const out: string[] = [];
    for (let w = 0; w < 4; w++) {
      const b = Buffer.from(hex.slice(w * 8, w * 8 + 8), 'hex');
      const word = Buffer.from([b[3], b[2], b[1], b[0]]);
      out.push(word.toString('hex', 0, 2), word.toString('hex', 2, 4));
    }
    return out.join(':');
  }
  return null;
}

const v4num = (a: string) => a.split('.').reduce((n, p) => n * 256 + Number(p), 0);
const inV4 = (a: string, base: string, bits: number) => (v4num(a) >>> (32 - bits)) === (v4num(base) >>> (32 - bits));

/**
 * Whether an address (as procAddress writes it) is one a door of this kind may listen on: an ssh door only 127.0.0.0/8
 * (never ::1: Apache listens on 127.0.0.1, so a listener on ::1 is someone else's), a tailscale door only the tailnet's
 * ranges (100.x.y.z/10, fd7a:115c:a1e0::/48). Never 0.0.0.0 or ::, which are every address.
 */
export function doorAddressAllowed(addr: string, mode: PrivateMode): boolean {
  let v4: string | null = /^\d+\.\d+\.\d+\.\d+$/.test(addr) ? addr : null;
  const groups = addr.includes(':') ? addr.split(':') : null;
  if (groups && groups.length === 8) {
    // ::ffff:a.b.c.d, as tcp6 writes it
    if (groups.slice(0, 5).every((g) => /^0+$/.test(g)) && /^ffff$/i.test(groups[5])) {
      const n = parseInt(groups[6], 16) * 65536 + parseInt(groups[7], 16);
      v4 = [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
    } else {
      // Tailscale's IPv6 range, fd7a:115c:a1e0::/48
      return mode === 'tailscale' && /^fd7a$/i.test(groups[0]) && /^115c$/i.test(groups[1]) && /^a1e0$/i.test(groups[2]);
    }
  }
  if (!v4) return false;
  if (mode === 'ssh') return inV4(v4, '127.0.0.0', 8);
  // Tailscale's IPv4 range, 100.x.y.z/10
  return inV4(v4, '100.64.0.0', 10);
}

/**
 * The listeners on `ports` (from /proc/net/tcp and tcp6's text) that break the door's rules, as "address:port": on an
 * address the door may not use, or (with " owned by uid N") not owned by `ownerUid` (root, the only one who can listen below
 * 1024; a listener of another account there would catch visits meant for CodeWorks).
 */
export function wideListeners(tables: string[], ports: number[], mode: PrivateMode, ownerUid = 0): string[] {
  const out: string[] = [];
  for (const t of tables) {
    for (const line of t.split('\n').slice(1)) {
      const f = line.trim().split(/\s+/);
      if (f.length < 8 || f[3] !== '0A') continue; // 0A: listening
      const [hex, portHex] = f[1].split(':');
      const port = parseInt(portHex ?? '', 16);
      if (!ports.includes(port)) continue;
      const addr = procAddress(hex ?? '');
      if (addr === null || !doorAddressAllowed(addr, mode)) out.push(`${addr ?? hex}:${port}`);
      else if (Number(f[7]) !== ownerUid || !/^\d+$/.test(f[7])) out.push(`${addr}:${port} owned by uid ${f[7]}`);
    }
  }
  return [...new Set(out)].sort();
}

export const LISTEN_CHECK_MS = 60_000;
/** Who must own the door's listeners: root, or a test copy's scratch Apache user (doorTestEnv), looked up by name. */
function listenerOwner(): number | null {
  const user = testDeps.apacheUser ?? doorTestEnv().apacheUser;
  if (!user) return 0;
  try { return uidOfUser(user, fs.readFileSync('/etc/passwd', 'utf8')); } catch { return null; }
}
let listenCache: { at: number; key: string; wide: string[] } | null = null;
/** The door's own wide listeners, read at most once a minute (reading only). Unreadable /proc counts as a problem. */
export function doorWideListeners(door: Extract<Door, { mode: PrivateMode }>): string[] {
  const ports = [door.app.port, door.preview.port];
  const key = `${door.mode}:${ports.join(',')}`;
  const now = nowMs();
  if (listenCache && listenCache.key === key && now - listenCache.at < LISTEN_CHECK_MS) return listenCache.wide;
  const proc = testDeps.proc ?? '/proc';
  const tables: string[] = [];
  let read = 0;
  for (const t of ['tcp', 'tcp6']) { try { tables.push(fs.readFileSync(`${proc}/net/${t}`, 'utf8')); read++; } catch { /* none */ } }
  const owner = listenerOwner();
  const wide = !read ? ['(the server\'s list of listeners could not be read)']
    : owner === null ? ['(the test copy\'s Apache user is unknown)'] : wideListeners(tables, ports, door.mode, owner);
  listenCache = { at: now, key, wide };
  return wide;
}

/* ------------------------------------------------------- the check ------------------------------------------------------- */

export interface DoorReq extends ViaReq { headers: Record<string, string | string[] | undefined> }

const one = (v: string | string[] | undefined): string | null => (typeof v === 'string' ? v : null);
const sha256 = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

const CLOSED = "This CodeWorks isn't set up to be reached yet (its door settings are missing or wrong).";
const WIDE = "This CodeWorks's door is open wider than its settings allow, so it is closed until that is fixed (run: sudo codeworks-door check).";
const NO_STAMP = 'Open CodeWorks through its own address (its door), not straight on the server.';
const BAD = "This visit didn't come through CodeWorks' door.";

/**
 * The check every visit to a clean server goes through first: the door's settings are good and this request came through
 * the door for `which` (the app, or the preview door). The message is what the visitor reads; the reason stays on the
 * server's side.
 */
export async function checkDoor(req: DoorReq, which: AccessWhich): Promise<DoorResult> {
  const d = readDoor();
  if ('error' in d) return { ok: false, code: 503, message: CLOSED };
  const door = d.door;
  if (door.mode === 'cloudflare') {
    const r = await checkPass(DATA_DIR, passOf(req.headers), which);
    if (!r.ok) return r;
    return { ok: true, sites: { app: { origin: `https://${r.config.app.hostname}`, host: r.config.app.hostname }, preview: { origin: `https://${r.config.preview.hostname}`, host: r.config.preview.hostname } } };
  }
  if (doorWideListeners(door).length) return { ok: false, code: 503, message: WIDE };
  const s = door[which];
  const stamp = one(req.headers[DOOR_HEADER]);
  if (stamp === null || stamp === '') return { ok: false, code: 401, message: NO_STAMP };
  if (stamp.length > 512 || !safeEqual(sha256(stamp), s.stampSha256)) return { ok: false, code: 403, message: BAD };
  if (!cameViaApache(req, { user: testDeps.apacheUser ?? doorTestEnv().apacheUser })) return { ok: false, code: 403, message: BAD };
  const host = (one(req.headers.host) ?? '').trim().toLowerCase();
  if (host !== s.host) return { ok: false, code: 403, message: BAD };
  return { ok: true, sites: { app: { origin: door.app.origin, host: door.app.host }, preview: { origin: door.preview.origin, host: door.preview.host } } };
}

/** The door's kind, or null when its settings can't be used. */
export function doorMode(): DoorMode | null {
  const d = readDoor();
  return 'error' in d ? null : d.door.mode;
}

/**
 * Headers only a visit through a door carries (the stamp, Cloudflare's pass and its edge headers). A route only programs on
 * the server may call (/api/hooks, /api/mod/*, /api/editor/*) refuses a request with any of them, whatever the door: it
 * came from outside (app.ts). Apache refuses those paths too; this keeps the refusal from resting on Apache alone.
 */
export const FRONT_DOOR_HEADERS: readonly string[] = [DOOR_HEADER, 'cf-access-jwt-assertion', 'cf-connecting-ip', 'cf-ray'];
export function frontDoorMarker(headers: Record<string, unknown>): boolean {
  return FRONT_DOOR_HEADERS.some((h) => headers[h] !== undefined);
}
