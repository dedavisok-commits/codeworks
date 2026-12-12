import http from 'node:http';
import type { Duplex } from 'node:stream';
import { COOKIE, CLEAN_COOKIE } from '../lib/auth.js';
import type { Ctx } from '../ctx.js';
import { isClean } from '../profile/index.js';
import { checkDoor, type DoorSites } from '../lib/door.js';
import { PV_COOKIE, newPass, passLogin, passPort, prunePasses, takeTokenPass } from './previewPass.js';

export const PORT_COOKIE = 'cw_preview_port';
export const previewPort = () => Number(process.env.CODEWORKS_PREVIEW_PORT ?? 7602);

/**
 * Services the preview never connects to, whatever is typed. SSH (22), mail (25) and MariaDB (3306) are no web pages,
 * and a browser request sent to them is junk at best. OpenClaw's gateway (18789) is the assistant's brain: it answers HTTP, so
 * the preview would put it on :7444, reachable from the LAN by anyone with a CodeWorks login. Port 8000 was on this list
 * from the first build with no reason written down; a project's web app runs there, so Preview shows it since
 * 2026-10-13. web/src/panels/Preview/ports.ts keeps the same list for the window's own check.
 */
const DENY_PORTS = new Set([22, 25, 3306, 18789]);

/** Ports the preview may target: unprivileged, and never CodeWorks itself (7600-7699) or a service on DENY_PORTS. */
export function validatePort(v: unknown): number | null {
  const s = String(v ?? '');
  if (!/^\d{1,5}$/.test(s)) return null;
  const n = Number(s);
  // Never CodeWorks' own: its app and preview ports (7600-7699), and its door's browser-side ports (7443, 7444; the server
  // side, 743 and 744, is below 1024 and refused with the rest), so the preview can't be pointed back at CodeWorks itself.
  if (n < 1024 || n > 65535 || (n >= 7600 && n <= 7699) || n === 7443 || n === 7444 || DENY_PORTS.has(n)) return null;
  return n;
}

/** `to` must be a same-origin path: one leading slash, no scheme-relative or backslash tricks, no control characters. */
export function validateTo(to: unknown): string | null {
  if (typeof to !== 'string' || !/^\/(?!\/)/.test(to) || to.includes('\\') || /[\x00-\x1f\x7f]/.test(to)) return null;
  return to;
}

/**
 * A path the clean server's pass bridge may send the browser on to (services/previewPass.ts): validateTo's paths, but never
 * one of the door's own /__cw/ addresses (after the URL's own normalising: /./__cw/port is /__cw/port), so a link through
 * the bridge can't land on /__cw/port and re-point the preview. Anything else becomes "/".
 */
export function safePreviewTo(to: unknown): string {
  const t = validateTo(to);
  if (!t) return '/';
  let p: string;
  try { p = new URL(t, 'http://x').pathname; } catch { return '/'; }
  return /^\/__cw(\/|$)/i.test(p) ? '/' : t;
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

/** Cookies a previewed site never gets: CodeWorks' own, and Cloudflare Access's sign-in (CF_Authorization). Both
 *  editions strip all of them: at home no CF_Authorization ever comes in, so nothing changes there. */
const OURS = [COOKIE, CLEAN_COOKIE, PORT_COOKIE, PV_COOKIE, 'CF_Authorization'];

/** Cookie header to forward upstream: everything except CodeWorks' own cookies and Cloudflare Access's. */
export function stripCookies(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const kept = header.split(';').map((s) => s.trim()).filter((c) => c && !OURS.some((n) => c.startsWith(`${n}=`)));
  return kept.length ? kept.join('; ') : undefined;
}

/**
 * On a clean server, the request headers a previewed site never gets: Cloudflare's (cf-*, among them Access's pass,
 * cf-access-jwt-assertion, which lets a holder past the door's Google sign-in for 30 days, and the client's email) and the
 * forwarding ones. At home none of these come in, and nothing changes.
 */
export function dropEdgeHeaders(h: http.OutgoingHttpHeaders): void {
  // x-cw-door: a private door's stamp (lib/door.ts), a secret a previewed site must never see.
  for (const k of Object.keys(h)) if (/^cf-/i.test(k) || /^cdn-loop$/i.test(k) || /^x-forwarded-/i.test(k) || /^x-cw-door$/i.test(k)) delete h[k];
}

/**
 * Whether a previewed site's Set-Cookie line goes on to the browser. Never one named like CodeWorks' own (cw_*, with or
 * without __Host-/__Secure-). On a clean server (`clean`) also never one with a Domain attribute: the preview address is
 * a subdomain of the same domain as CodeWorks' own address, so such a cookie (CF_Authorization above all, which would
 * swap the owner's Cloudflare sign-in for one the site chose) would reach CodeWorks too; nor CF_Authorization itself.
 */
export function keepUpstreamCookie(line: string, clean: boolean): boolean {
  if (/^\s*(?:__host-|__secure-)?cw_/i.test(line)) return false;
  if (!clean) return true;
  if (/^\s*CF_Authorization\s*=/i.test(line)) return false;
  return !line.split(';').slice(1).some((a) => /^\s*domain\s*=/i.test(a));
}

/** Remove frame-ancestors from an upstream CSP and return the remaining policy ('' when nothing is left). */
export function stripFrameAncestors(csp: string): string {
  return csp.split(';').map((d) => d.trim()).filter((d) => d && !/^frame-ancestors(\s|$)/i.test(d)).join('; ');
}

function hostOf(req: http.IncomingMessage): string {
  const h = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim();
  return h.replace(/:\d+$/, '').replace(/[^\w.:[\]-]/g, '');
}
const isHttps = (req: http.IncomingMessage) => String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https';

/** Who may show the preview in a frame: CodeWorks' own page (on a clean server, its own address from access.json). */
export function frameAncestors(req: http.IncomingMessage, appPort: number, cfg: DoorSites | null = null): string {
  if (cfg) return `frame-ancestors ${cfg.app.origin}`;
  const host = hostOf(req);
  return `frame-ancestors https://${host}:7443` + (isHttps(req) ? '' : ` http://${host}:${appPort}`);
}

const page = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{font:15px system-ui;background:#0f1115;color:#e6e9ef;display:grid;place-items:center;height:100vh;margin:0}main{max-width:460px;padding:24px;line-height:1.5}a{color:#60a5fa}code{background:#1d2330;padding:1px 5px;border-radius:4px}</style><main>${body}</main>`;

export interface PreviewServer { server: http.Server; close(): Promise<void> }

/** `fd`: a listening socket to serve on instead of binding host and port (the one systemd passes, lib/systemdSockets.ts). */
export function startPreviewProxy(ctx: Ctx, opts: { port?: number; appPort?: number; host?: string; fd?: number } = {}): Promise<PreviewServer> {
  const listenPort = opts.port ?? previewPort();
  const appPort = opts.appPort ?? Number(process.env.CODEWORKS_PORT ?? 7600);
  /**
   * The CodeWorks login a preview request carries, or null. At home, CodeWorks' own cookie (cw_sid): the door shares
   * CodeWorks' host name. On a clean server the door has an address of its own, which cw_sid never reaches, so its own
   * cookie cw_pv stands for the login (services/previewPass.ts).
   */
  const loginOf = (req: http.IncomingMessage): string | null => {
    const cookies = parseCookies(req.headers.cookie);
    const id = isClean() ? passLogin(cookies[PV_COOKIE]) : cookies[COOKIE];
    return id && ctx.auth.getSession(id, Date.now(), false) ? id : null;
  };
  /** The port to show: at home the port cookie; on a clean server the pass's own (services/previewPass.ts), never a cookie. */
  const portOf = (req: http.IncomingMessage): number | null => {
    const cookies = parseCookies(req.headers.cookie);
    return isClean() ? passPort(cookies[PV_COOKIE]) : validatePort(cookies[PORT_COOKIE]);
  };
  // Each open tunnel (a dev server's live reload and the like) remembers the login it opened with and is cut when that
  // login ends: at once after a sign-out or a password change, else within the check (as ws.ts does for the app's own).
  const tunnels = new Map<Duplex, string>();
  const checkTunnels = () => {
    const now = Date.now();
    for (const [sock, id] of tunnels) if (!ctx.auth.getSession(id, now, false)) { tunnels.delete(sock); sock.destroy(); }
    if (isClean()) prunePasses((login) => !!ctx.auth.getSession(login, now, false));
  };
  const tunnelCheck = setInterval(checkTunnels, Number(process.env.CODEWORKS_LOGIN_CHECK_MS) || 30_000); // tests change it
  tunnelCheck.unref();
  const stopTunnelWatch = ctx.auth.onLoginsChanged(checkTunnels);
  const appLink = (req: http.IncomingMessage, cfg: DoorSites | null) => (cfg ? `${cfg.app.origin}/` : isHttps(req) ? `https://${hostOf(req)}:7443/` : `http://${hostOf(req)}:${appPort}/`);

  const server = http.createServer((req, res) => {
    // An exception in a request handler would crash the whole service: answer 400 instead.
    const fail = () => {
      if (!res.headersSent) res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Bad request');
    };
    if (!isClean()) { try { handle(req, res, null); } catch { fail(); } return; }
    // A clean server: through the preview door first (lib/door.ts: its own Cloudflare Access application, or its own stamp).
    void checkDoor(req, 'preview').then((r) => {
      if (!r.ok) {
        res.writeHead(r.code, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(r.message);
        return;
      }
      try { handle(req, res, r.sites); } catch { fail(); }
    }).catch(fail);
  });

  const handle = (req: http.IncomingMessage, res: http.ServerResponse, cfg: DoorSites | null) => {
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    const url = new URL(req.url ?? '/', 'http://x');
    if (cfg && url.pathname === '/__cw/pass') {
      // services/previewPass.ts step 3: the one-time token from CodeWorks becomes this door's own cookie.
      const pass = takeTokenPass(url.searchParams.get('t'));
      const login = pass?.login;
      if (!login || !ctx.auth.getSession(login, Date.now(), false)) {
        res.writeHead(403, { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': frameAncestors(req, appPort, cfg) });
        res.end(page('Preview link expired', `<h2>This preview link has expired</h2><p>Reload the preview, or <a href="${appLink(req, cfg)}" target="_top">open CodeWorks</a> and sign in first.</p>`));
        return;
      }
      const to = safePreviewTo(url.searchParams.get('to') ?? '/');
      // A token from GET /api/preview-open (CodeWorks' own page asked for this port) also picks the port, kept with the
      // pass on the server; a plain one (the bridge) keeps the port the browser's last pass showed, if any.
      const port = (pass?.port ? validatePort(pass.port) : null) ?? passPort(parseCookies(req.headers.cookie)[PV_COOKIE]) ?? undefined;
      res.writeHead(302, { ...headers, Location: to, 'Set-Cookie': `${PV_COOKIE}=${newPass(login, port)}; Path=/; HttpOnly; Secure; SameSite=Lax` });
      res.end();
      return;
    }
    if (!loginOf(req)) {
      if (cfg && (req.method === 'GET' || req.method === 'HEAD')) {
        // services/previewPass.ts step 1: CodeWorks hands this browser a pass for the door, then sends it back here.
        const back = safePreviewTo(req.url ?? '/');
        res.writeHead(302, { ...headers, Location: `${cfg.app.origin}/api/preview-pass?to=${encodeURIComponent(back)}` });
        res.end();
        return;
      }
      res.writeHead(401, { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': frameAncestors(req, appPort, cfg) });
      res.end(page('Sign in to CodeWorks', `<h2>Sign in first</h2><p>The preview needs your CodeWorks login. <a href="${appLink(req, cfg)}" target="_top">Open CodeWorks</a>, sign in, then reload this preview.</p>`));
      return;
    }
    const m = /^\/__cw\/port\/([^/]+)\/?$/.exec(url.pathname);
    if (m) {
      // Only CodeWorks (https://host:7443, same-site) or a typed URL may pick the port. The previewed app itself
      // (same-origin on :7444) must not be able to re-point the proxy at another local service and read it.
      // On a clean server the door is a site of its own: anything reaching it through the pass bridge counts as
      // same-site, and the previewed page can even make a request look typed (pushState to /__cw/port, then a reload
      // sends 'none'). So there the port is taken ONLY from the one-time token of GET /api/preview-open, which CodeWorks'
      // own page asks for (services/previewPass.ts); this address picks nothing.
      const site = req.headers['sec-fetch-site'];
      if (cfg || site === 'same-origin' || site === 'cross-site') {
        res.writeHead(403, { ...headers, 'Content-Type': 'text/plain' });
        res.end(cfg ? 'The preview port can only be changed from CodeWorks: open the page from its Preview window.' : 'The preview port can only be changed from CodeWorks.');
        return;
      }
      const port = validatePort(m[1]);
      const to = validateTo(url.searchParams.get('to') ?? '/');
      if (!port || !to) {
        res.writeHead(400, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page('Bad preview request', '<h2>Cannot preview that</h2><p>The port must be from 1024 to 65535, not CodeWorks\' own (7600-7699) and not a blocked service (SSH, mail, MariaDB, OpenClaw\'s gateway), and the path must start with <code>/</code>.</p>'));
        return;
      }
      const secure = !!cfg || isHttps(req) || ['localhost', '127.0.0.1'].includes(hostOf(req));
      res.writeHead(302, { ...headers, Location: to, 'Set-Cookie': `${PORT_COOKIE}=${port}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}` });
      res.end();
      return;
    }
    const port = portOf(req);
    if (!port) {
      res.writeHead(409, { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': frameAncestors(req, appPort, cfg) });
      res.end(page('No preview port', '<h2>No port selected</h2><p>Pick a port in the CodeWorks Preview panel.</p>'));
      return;
    }
    const fwd = { ...req.headers, host: `127.0.0.1:${port}` } as http.OutgoingHttpHeaders;
    const cookie = stripCookies(req.headers.cookie);
    if (cookie) fwd.cookie = cookie; else delete fwd.cookie;
    delete fwd['x-forwarded-host']; delete fwd['x-forwarded-proto']; delete fwd['x-forwarded-for'];
    if (cfg) dropEdgeHeaders(fwd);
    const up = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: fwd }, (ur) => {
      const h = { ...ur.headers } as http.OutgoingHttpHeaders;
      delete h['x-frame-options'];
      // Upstream apps must never set or overwrite CodeWorks cookies (cw_sid, cw_preview_port). On a clean server they
      // also never set one for the whole domain (Domain=), which would reach CodeWorks' own address and every other
      // client's (keepUpstreamCookie), nor Cloudflare Access's sign-in.
      const sc = ur.headers['set-cookie'];
      if (sc) { const keep = sc.filter((c) => keepUpstreamCookie(c, !!cfg)); if (keep.length) h['set-cookie'] = keep; else delete h['set-cookie']; }
      const csp = ur.headers['content-security-policy'];
      const rest = csp ? stripFrameAncestors(Array.isArray(csp) ? csp.join('; ') : csp) : '';
      delete h['content-security-policy'];
      const out: string[] = [frameAncestors(req, appPort, cfg)];
      if (rest) out.push(rest);
      h['content-security-policy'] = out.join(', ');
      res.writeHead(ur.statusCode ?? 502, ur.statusMessage, h);
      ur.pipe(res);
    });
    up.on('error', () => {
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(502, { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': frameAncestors(req, appPort, cfg) });
      res.end(page('Nothing is listening', `<h2>Nothing is listening on port ${port}</h2><p>Start your dev server (for example <code>npm run dev</code>) and reload. It may bind to <code>127.0.0.1</code> or <code>0.0.0.0</code>.</p>`));
    });
    req.pipe(up);
    res.on('close', () => up.destroy());
  };

  server.on('upgrade', (req, socket: Duplex, head) => {
    // Node drops its own error listener on upgraded sockets: a client reset here must not crash the service.
    let upgraded = false;
    socket.on('error', () => socket.destroy());
    const deny = (code: number, msg: string) => { if (!upgraded) socket.end(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\n\r\n`); else socket.destroy(); };
    const mark = () => { upgraded = true; };
    if (!isClean()) { try { handleUpgrade(req, socket, head, deny, mark, null); } catch { deny(400, 'Bad Request'); } return; }
    void checkDoor(req, 'preview').then((r) => {
      if (!r.ok) return deny(r.code, r.code === 401 ? 'Unauthorized' : r.code === 403 ? 'Forbidden' : 'Service Unavailable');
      try { handleUpgrade(req, socket, head, deny, mark, r.sites); } catch { deny(400, 'Bad Request'); }
    }).catch(() => deny(500, 'Internal Server Error'));
  });

  const handleUpgrade = (req: http.IncomingMessage, socket: Duplex, head: Buffer, deny: (code: number, msg: string) => void, markUpgraded: () => void, cfg: DoorSites | null) => {
    const login = loginOf(req);
    if (!login) return deny(401, 'Unauthorized');
    const origin = req.headers.origin;
    if (origin) {
      let oh = '';
      try { oh = new URL(origin).host; } catch { /* bad origin */ }
      const want = cfg ? cfg.preview.host : String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim();
      if (!oh || oh !== want) return deny(403, 'Forbidden');
    }
    const port = portOf(req);
    if (!port) return deny(409, 'No preview port');
    const fwd = { ...req.headers, host: `127.0.0.1:${port}` } as http.OutgoingHttpHeaders;
    const cookie = stripCookies(req.headers.cookie);
    if (cookie) fwd.cookie = cookie; else delete fwd.cookie;
    if (cfg) dropEdgeHeaders(fwd);
    const up = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: fwd });
    socket.on('close', () => up.destroy());
    up.on('response', (r) => { socket.end(`HTTP/1.1 ${r.statusCode} ${r.statusMessage}\r\nConnection: close\r\n\r\n`); r.resume(); });
    up.on('upgrade', (r, upSocket, upHead) => {
      markUpgraded();
      let raw = `HTTP/1.1 101 ${r.statusMessage || 'Switching Protocols'}\r\n`;
      for (let i = 0; i < r.rawHeaders.length; i += 2) raw += `${r.rawHeaders[i]}: ${r.rawHeaders[i + 1]}\r\n`;
      socket.write(raw + '\r\n');
      if (upHead.length) socket.write(upHead);
      if (head.length) upSocket.write(head);
      upSocket.pipe(socket); socket.pipe(upSocket);
      upSocket.on('error', () => socket.destroy()); socket.on('error', () => upSocket.destroy());
      socket.on('close', () => upSocket.destroy()); upSocket.on('close', () => socket.destroy());
      tunnels.set(socket, login);
      socket.on('close', () => tunnels.delete(socket));
    });
    up.on('error', () => deny(502, 'Bad Gateway'));
    up.end();
  };

  return new Promise((resolve, reject) => {
    const fail = (e: Error) => { clearInterval(tunnelCheck); stopTunnelWatch(); reject(e); };
    server.once('error', fail);
    // close() below then closes only this process's copy of a socket systemd passed: its own keeps the port listening.
    server.listen(opts.fd !== undefined ? { fd: opts.fd } : { port: listenPort, host: opts.host ?? '127.0.0.1' }, () => {
      server.off('error', fail);
      resolve({ server, close: () => new Promise((r) => { clearInterval(tunnelCheck); stopTunnelWatch(); server.closeAllConnections(); server.close(() => r()); }) });
    });
  });
}
