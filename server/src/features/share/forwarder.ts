import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { parseSs, reachesLoopback } from '../../services/localSites.js';

/**
 * Share's forwarder: a small web server CodeWorks itself runs on 127.0.0.1 (a port of its own, picked by the system,
 * loopback only) between cloudflared and the dev server. cloudflared's --url points here, never at the dev server, because the
 * dev server is the session's own program and is treated as possibly hostile:
 * - Until the link is confirmed (the outside check saw Cloudflare's sign-in), it answers every request 503 and passes nothing on.
 * - On every request it blocks (404, nothing passed on) what a dev server must never hand out: any path part that starts with a
 *   dot (/.env*, /.git, /.codeworks, /.claude, ...), Vite's /@fs/ (any file by its full path), database files (sqlite, db),
 *   private keys by their usual names, and paths it can't read plainly (bad or double percent-encoding, backslashes, NUL, `;`, anything outside ASCII).
 * - On every request it checks first that the very same listening socket still holds the dev server's port (`ss`, cached for
 *   SOCKET_CACHE_MS and shared between requests that arrive together); a different or missing one ends the link at once.
 * - It strips Cloudflare Access's own token (the CF_Authorization cookie, Cf-Access-Jwt-Assertion) so the dev server never gets
 *   the visitor's pass, and sends Host as localhost:<port>, as a browser on this server would.
 * - It notes every path it is asked for that holds the outside check's nonce: a nonce that reached it means the link let a request
 *   through without the email check.
 * It is not a wall: the dev server can still hand out any file the server's user can read under another name, and anything it
 * passes requests on to. It blocks the common secret paths.
 */

export const SOCKET_CACHE_MS = 500;
export const BLOCK_EXT = /\.(?:sqlite3?|sqlitedb|db3?|db-wal|db-shm|sqlite-wal|sqlite-shm)$/i;
export const BLOCK_NAME = /^(?:id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|authorized_keys|known_hosts)$/i;

/** Why a request path must not reach the dev server, or null. `raw` is the request's URL as sent (path and query). */
export function blockedWhy(raw: string): string | null {
  const q = raw.indexOf('?');
  const p = (q < 0 ? raw : raw.slice(0, q)).slice(0, 4096);
  if (!p.startsWith('/') || /[\\\0]/.test(p)) return 'not a plain path';
  const parts = p.split('/');
  for (const enc of parts) {
    let part: string;
    try { part = decodeURIComponent(enc); } catch { return 'not a plain path'; }
    if (/[/\\\0%;]/.test(part)) return 'not a plain path'; // a slash, NUL, a second encoding or a path parameter
    if (/[^\x20-\x7e]/.test(part)) return 'not a plain path'; // only plain ASCII (no fullwidth dots, no control characters)
    if (part.startsWith('.')) return 'a hidden file or folder';
    if (/^@fs$/i.test(part)) return 'a file by its full path';
    if (BLOCK_NAME.test(part)) return 'a key file';
    if (BLOCK_EXT.test(part)) return 'a database file';
  }
  return null;
}

let thisBoot: string | undefined;
const bootId = (): string => {
  if (thisBoot === undefined) { try { thisBoot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); } catch { thisBoot = ''; } }
  return thisBoot;
};

/**
 * The listening socket(s) a connection to 127.0.0.1:<port> reaches, as Preview's list writes them (localSites webPorts:
 * "<boot id>:<inodes>"), from `ss` output; null when there is none, a socket shows no inode, or the boot can't be read.
 */
export function socketFromSs(out: string, port: number, boot: string): string | null {
  const l = parseSs(out).find((x) => x.port === port);
  if (!l || !l.loopback || !boot) return null;
  const lines = l.lines.filter((x) => reachesLoopback(x.host));
  if (!lines.length || !lines.every((x) => x.ino)) return null;
  return `${boot}:${lines.map((x) => x.ino!).sort((a, b) => a - b).join(',')}`;
}

/** This port's socket now (`ss -ltnHe sport = :<port>`, 4 s at most). */
export function socketOf(port: number): Promise<string | null> {
  return new Promise((resolve) => execFile('ss', ['-ltnHe', 'sport', '=', `:${port}`], { timeout: 4000 }, (_e, out) => resolve(socketFromSs(String(out ?? ''), port, bootId()))));
}

export interface ForwarderOpts {
  /** The dev server's port. */
  port: number;
  /** The socket that held it when the link was made: every request needs the same one. */
  socket: string;
  /** Reads the port's socket now (socketOf; tests give a stand-in). */
  socketNow(port: number): Promise<string | null>;
  /** Called once when the socket changed or went: the link must end. */
  onChanged(): void;
}

export interface Forwarder {
  port: number;
  /** Let requests through (the link was confirmed). Until then every request gets 503. */
  open(): void;
  /** Has a request whose path holds this text reached the forwarder? */
  saw(nonce: string): boolean;
  /** Start noting paths that hold this text. */
  watchFor(nonce: string): void;
  close(): Promise<void>;
}

const STRIP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'cf-access-jwt-assertion', 'cf-access-authenticated-user-email', 'proxy-authorization']);

/** The visitor's headers for the dev server: hop-by-hop and Cloudflare Access's own taken out, Host set to localhost:<port>. */
export function upstreamHeaders(h: http.IncomingHttpHeaders, port: number, keepUpgrade = false): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {};
  for (const [k, v] of Object.entries(h)) {
    if (v === undefined || STRIP.has(k.toLowerCase())) continue;
    out[k] = v;
  }
  if (typeof h.cookie === 'string') {
    const kept = h.cookie.split(';').map((c) => c.trim()).filter((c) => c && !/^CF_Authorization=/i.test(c) && !/^CF_AppSession=/i.test(c));
    if (kept.length) out.cookie = kept.join('; '); else delete out.cookie;
  }
  out.host = `localhost:${port}`;
  if (keepUpgrade && h.upgrade) { out.connection = 'Upgrade'; out.upgrade = h.upgrade; }
  return out;
}

export async function startForwarder(o: ForwarderOpts): Promise<Forwarder> {
  let opened = false;
  let ended = false;
  const nonces = new Set<string>();
  const piped = new Set<net.Socket>();
  /** Plain requests on their way to the dev server: a visitor leaving, or close(), ends them (a stream would hold them open). */
  const ups = new Set<http.ClientRequest>();
  const seen = new Set<string>();
  let check: { at: number; p: Promise<boolean> } | null = null;
  /** Is the same socket still on the port? Read again at most every SOCKET_CACHE_MS; a change ends the link once. */
  const sameSocket = (): Promise<boolean> => {
    if (ended) return Promise.resolve(false);
    if (check && Date.now() - check.at < SOCKET_CACHE_MS) return check.p;
    const p = o.socketNow(o.port).then((s) => s === o.socket, () => false).then((ok) => {
      if (!ok && !ended) { ended = true; try { o.onChanged(); } catch { /* the caller's */ } }
      return ok;
    });
    check = { at: Date.now(), p };
    return p;
  };
  const note = (url: string) => { for (const n of nonces) if (url.includes(n)) seen.add(n); };
  const deny = (res: http.ServerResponse, code: number, text: string) => {
    if (res.headersSent) { res.destroy(); return; }
    res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end(text);
  };

  const server = http.createServer(async (req, res) => {
    const url = req.url ?? '/';
    note(url);
    if (!opened || ended) return deny(res, 503, 'This link is not open.');
    if (blockedWhy(url)) return deny(res, 404, 'Not shared.');
    if (!(await sameSocket())) return deny(res, 503, 'This link has ended.');
    const up = http.request({ host: '127.0.0.1', port: o.port, method: req.method, path: url, headers: upstreamHeaders(req.headers, o.port) }, (ur) => {
      const headers = { ...ur.headers };
      for (const k of Object.keys(headers)) if (STRIP.has(k.toLowerCase())) delete headers[k];
      res.writeHead(ur.statusCode ?? 502, headers);
      ur.pipe(res);
    });
    ups.add(up);
    up.on('close', () => ups.delete(up));
    up.on('error', () => deny(res, 502, 'The dev server did not answer.'));
    res.on('close', () => { if (!res.writableFinished) up.destroy(); });
    req.pipe(up);
  });
  server.on('upgrade', async (req, sock: net.Socket, head: Buffer) => {
    const url = req.url ?? '/';
    note(url);
    sock.on('error', () => sock.destroy());
    piped.add(sock);
    sock.on('close', () => piped.delete(sock));
    if (!opened || ended || blockedWhy(url) || !(await sameSocket())) { sock.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'); return; }
    sock.pause(); // nothing the visitor sends goes on until the dev server has said 101
    const up = net.connect(o.port, '127.0.0.1', () => {
      const h = upstreamHeaders(req.headers, o.port, true);
      const lines = [`${req.method ?? 'GET'} ${url} HTTP/1.1`, ...Object.entries(h).flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((x) => `${k}: ${String(x).replace(/[\r\n]/g, ' ')}`)), '', ''];
      up.write(lines.join('\r\n'));
    });
    // The dev server's answer head, read whole (16 KB at most) before anything else: only a 101 joins the two sides.
    let got = Buffer.alloc(0);
    let joined = false;
    const onHead = (b: Buffer) => {
      got = Buffer.concat([got, b]);
      const endAt = got.indexOf('\r\n\r\n');
      if (endAt < 0) { if (got.length > 16 * 1024) { up.destroy(); sock.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n'); } return; }
      up.off('data', onHead);
      if (!/^HTTP\/1\.[01] 101 /.test(got.subarray(0, Math.min(endAt, 200)).toString('latin1'))) {
        up.destroy();
        sock.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
        return;
      }
      joined = true;
      sock.write(got);
      if (head.length) up.write(head);
      up.pipe(sock); sock.pipe(up);
      sock.resume();
    };
    up.on('data', onHead);
    up.on('error', () => sock.destroy());
    up.on('close', () => { if (!joined) sock.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n'); });
    sock.on('close', () => up.destroy());
  });
  server.headersTimeout = 20_000;
  server.requestTimeout = 120_000;
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve()); });
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    open: () => { opened = true; },
    saw: (n) => seen.has(n),
    watchFor: (n) => { nonces.add(n); },
    close: () => new Promise<void>((resolve) => { ended = true; server.close(() => resolve()); server.closeAllConnections?.(); for (const s of piped) s.destroy(); for (const u of ups) u.destroy(); }),
  };
}
