import http from 'node:http';
import type { Duplex } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { loginCookie } from '../../lib/auth.js';
import { setupPending } from '../../lib/setup.js';
import { isClean } from '../../profile/index.js';
import { dropEdgeHeaders, keepUpstreamCookie, parseCookies, stripCookies, stripFrameAncestors } from '../previewProxy.js';
import { CODE_PREFIX, codeServerTarget } from './settings.js';

/**
 * The Code window's door to code-server. code-server runs
 * with no password of its own on a private socket, and anyone it lets in gets a terminal as CodeWorks' own Unix user, so this
 * door is the only thing standing between it and the network: every request needs a live CodeWorks login, comes from
 * CodeWorks' own page, and never reaches code-server's port proxies. Plain HTTP goes through registerCodeProxy's routes;
 * websockets come through ws.ts (its login and Origin checks first), then codeUpgrade.
 */

type Refusal = { code: number; message: string };

/** Request headers code-server never gets: CodeWorks' own device stamp (Apache's proxy secret), its CSRF token, and any
 *  credentials meant for CodeWorks. */
const DROP_REQUEST = ['x-cw-device', 'x-csrf-token', 'authorization', 'proxy-authorization'];

/**
 * The part of a raw request URL after /code-server, as code-server should see it ('/code-server' alone is '/'), or null
 * when the URL isn't plainly under the prefix. The router decodes %xx before matching, so /code%2Dserver/ reaches these
 * routes too; such a URL is refused rather than guessed at.
 */
export function upstreamPath(rawUrl: string | undefined): string | null {
  const raw = rawUrl ?? '';
  if (!raw.startsWith(CODE_PREFIX)) return null;
  const rest = raw.slice(CODE_PREFIX.length);
  if (rest === '') return '/';
  if (rest[0] === '?') return `/${rest}`;
  return rest[0] === '/' ? rest : null;
}

/**
 * Why the path (no query) code-server would get must be refused, or null. Bad encoding, a backslash, a control character
 * or a dot segment (browsers resolve those before sending, so only a hand-made request has one) is a bad request. Its port
 * proxies, /proxy/<port>/ and /absproxy/<port>/ (also off by --disable-proxy in its config), would reach any local service
 * through this door: refused however they are spelled (case, %xx, doubled slashes).
 */
export function pathRefusal(p: string): Refusal | null {
  let decoded: string;
  try { decoded = decodeURIComponent(p); } catch { return { code: 400, message: 'Bad path' }; }
  if (/[\\\x00-\x1f\x7f]/.test(decoded)) return { code: 400, message: 'Bad path' };
  if (decoded.split('/').some((s) => s === '.' || s === '..')) return { code: 400, message: 'Bad path' };
  if (/^\/(?:abs)?proxy(?:\/|$)/i.test(decoded.replace(/\/{2,}/g, '/'))) return { code: 403, message: 'Forbidden' };
  return null;
}

/** The headers code-server gets: as received (Host and X-Forwarded-* included: code-server's own websocket check
 *  compares Origin with them), minus CodeWorks' and Cloudflare's cookies and the headers above. A clean server also drops
 *  Cloudflare's edge headers, Access's pass among them. */
export function forwardHeaders(h: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  const fwd = { ...h } as http.OutgoingHttpHeaders;
  const cookie = stripCookies(h.cookie);
  if (cookie) fwd.cookie = cookie; else delete fwd.cookie;
  for (const k of DROP_REQUEST) delete fwd[k];
  if (isClean()) dropEdgeHeaders(fwd);
  return fwd;
}

/** A Location header as the browser should follow it: code-server's own absolute paths go back under /code-server. */
export function rewriteLocation(loc: string): string {
  return /^\/(?![/\\])/.test(loc) ? CODE_PREFIX + loc : loc;
}

/**
 * The address where code-server hands out any file its user can read, a project's files among them, as the browser's
 * own type (x.html as a page, .svg too). Workspace Trust doesn't apply, and a link to one is same-origin with CodeWorks.
 */
const isFileRoute = (path: string): boolean => /\/vscode-remote-resource\/?$/i.test(path);

/** code-server's response headers as the browser gets them (spec step 6). `path`: the one code-server was asked for. */
export function responseHeaders(h: http.IncomingHttpHeaders, path = ''): http.OutgoingHttpHeaders {
  const out = { ...h } as http.OutgoingHttpHeaders;
  // Never a cookie named like CodeWorks' own (cw_*); on a clean server never one for the whole domain (keepUpstreamCookie).
  const sc = h['set-cookie'];
  if (sc) { const keep = sc.filter((c) => keepUpstreamCookie(c, isClean())); if (keep.length) out['set-cookie'] = keep; else delete out['set-cookie']; }
  // A service worker stays inside /code-server/: it may not widen its scope to CodeWorks' whole address.
  delete out['service-worker-allowed'];
  if (typeof h.location === 'string') out.location = rewriteLocation(h.location);
  // Only CodeWorks' own page may frame it (the Code window); never another site.
  out['x-frame-options'] = 'SAMEORIGIN';
  const csp = h['content-security-policy'];
  const lines = (Array.isArray(csp) ? csp : csp ? [csp] : []).map((c) => { const rest = stripFrameAncestors(c); return rest ? `${rest}; frame-ancestors 'self'` : "frame-ancestors 'self'"; });
  // A file opened as a page runs in a sandbox: a repo's x.html never gets CodeWorks' origin (the editor's own uses of this
  // address are pictures, styles, fonts and fetches, which a sandbox policy doesn't touch).
  if (isFileRoute(path.split('?')[0])) lines.push('sandbox');
  out['content-security-policy'] = lines.length ? lines.join(', ') : "frame-ancestors 'self'"; // a comma joins policies: each is enforced
  return out;
}

const page = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{font:15px system-ui;background:#0f1115;color:#e6e9ef;display:grid;place-items:center;height:100vh;margin:0}main{max-width:480px;padding:24px;line-height:1.5}a{color:#60a5fa}code{background:#1d2330;padding:1px 5px;border-radius:4px}</style><main>${body}</main>`;

const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'",
};

function sendPage(res: http.ServerResponse, code: number, title: string, body: string): void {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(code, PAGE_HEADERS);
  res.end(page(title, body));
}

/** How long code-server may take to start answering a request (its first page after a start included). */
const HEADERS_MS = 60_000;
const SIGN_IN = '<h2>Sign in first</h2><p>The Code window needs your CodeWorks login. <a href="/" target="_top">Open CodeWorks</a>, sign in, then reload this window.</p>';
const NOT_RUNNING = `<h2>code-server isn't running</h2><p>On this server: <code>sudo systemctl start codeworks-code</code></p>`;

function siteOf(req: http.IncomingMessage): string {
  const v = req.headers['sec-fetch-site'];
  return (Array.isArray(v) ? v[0] : v ?? '').trim().toLowerCase();
}

/** One HTTP request through the door, in the spec's order: setup, login, which page sent it, path, then code-server. */
function serve(ctx: Ctx, req: http.IncomingMessage, res: http.ServerResponse): void {
  // 1. A clean server whose setup isn't finished opens nothing (app.ts has checked Cloudflare Access's pass already).
  if (isClean() && setupPending(() => ctx.auth.hasPassword())) return sendPage(res, 403, 'Setup not finished', '<h2>Setup is not finished</h2><p>Finish setting up CodeWorks first.</p>');
  // 2. A live CodeWorks login. Not slid: this answer can't carry CodeWorks' renewed cookie (the app's own requests do).
  if (!ctx.auth.getSession(parseCookies(req.headers.cookie)[loginCookie()], Date.now(), false)) return sendPage(res, 401, 'Sign in to CodeWorks', SIGN_IN);
  // 3. Only CodeWorks' own page, or a typed address of the editor itself. The login cookie is SameSite=Strict, but
  //    "same-site" pages (the Preview door on :7444, another client's server on a clean box) still carry it, and a link
  //    from another program counts as typed, so "none" opens only the editor's front page, never a file address.
  const up = upstreamPath(req.url);
  const site = siteOf(req);
  if (site && site !== 'same-origin' && !(site === 'none' && up?.split('?')[0] === '/')) return sendPage(res, 403, 'Not from CodeWorks', '<h2>Open this from CodeWorks</h2><p>Other pages cannot use the Code window.</p>');
  // 4. The path code-server would get.
  if (!up) return sendPage(res, 400, 'Bad request', '<h2>Bad request</h2>');
  const no = pathRefusal(up.split('?')[0]);
  if (no) return sendPage(res, no.code, no.code === 403 ? 'Not allowed' : 'Bad request', no.code === 403 ? '<h2>Not allowed</h2><p>code-server\'s port proxy is turned off here.</p>' : '<h2>Bad request</h2>');
  // The visitor left while the checks above ran: 'close' has fired already, so nothing below would ever hear of it.
  if (req.socket.destroyed) return;
  // 5. Upstream, streaming both ways. A code-server that takes the request and never answers gets a limit: the live site is
  //    HTTP/1.1, where a browser has six connections to CodeWorks, so a few hung ones would freeze every window.
  let answered = false;
  const hung = setTimeout(() => { if (!answered) { sendPage(res, 504, 'code-server is not answering', NOT_RUNNING); ureq.destroy(); } }, Number(process.env.CODEWORKS_CODE_HEADERS_MS) || HEADERS_MS); // tests change it
  hung.unref();
  const ureq = http.request({ ...codeServerTarget(), method: req.method, path: up, headers: forwardHeaders(req.headers) }, (ures) => {
    answered = true;
    clearTimeout(hung);
    ures.on('error', () => res.destroy());
    try {
      res.writeHead(ures.statusCode ?? 502, ures.statusMessage, responseHeaders(ures.headers, up));
    } catch {
      ures.resume();
      return sendPage(res, 502, 'Bad gateway', '<h2>code-server sent an answer that could not be passed on</h2>');
    }
    ures.pipe(res);
  });
  // 7. Nothing listening (or it went away before answering).
  ureq.on('error', () => { clearTimeout(hung); if (!res.writableEnded) sendPage(res, 502, 'code-server is not running', NOT_RUNNING); });
  req.on('error', () => ureq.destroy());
  res.on('close', () => { clearTimeout(hung); ureq.destroy(); });
  req.pipe(ureq);
}

// ---- websockets ----

/**
 * The open tunnels of one CodeWorks (keyed by its Auth), each with the login it opened with. A tunnel is cut when that
 * login ends: at once on a sign-out or a password change (Auth.onLoginsChanged), else within CODEWORKS_LOGIN_CHECK_MS, as
 * services/previewProxy.ts does for the preview's. Made on first use, so ws.ts can route here before the routes exist.
 */
interface Tunnels { socks: Map<Duplex, string>; stop(): void }
const trackers = new WeakMap<object, Tunnels>();

function tunnelsOf(ctx: Ctx): Tunnels {
  const had = trackers.get(ctx.auth);
  if (had) return had;
  const socks = new Map<Duplex, string>();
  const check = () => {
    const now = Date.now();
    for (const [sock, id] of socks) {
      let live = false;
      try { live = !!ctx.auth.getSession(id, now, false); } catch { /* a closed database: the login can't be shown live */ }
      if (!live) { socks.delete(sock); sock.destroy(); }
    }
  };
  const timer = setInterval(check, Number(process.env.CODEWORKS_LOGIN_CHECK_MS) || 30_000); // tests change it
  timer.unref();
  const stopWatch = ctx.auth.onLoginsChanged(check);
  const t: Tunnels = { socks, stop: () => { clearInterval(timer); stopWatch(); } };
  trackers.set(ctx.auth, t);
  return t;
}

/** Shutting down: every tunnel ends and the checks stop (open sockets would otherwise hold app.close() up). */
function endTunnels(ctx: Ctx): void {
  const t = trackers.get(ctx.auth);
  if (!t) return;
  trackers.delete(ctx.auth);
  t.stop();
  for (const sock of t.socks.keys()) sock.destroy();
  t.socks.clear();
}

const statusText = (s: string | undefined) => (s ?? '').replace(/[^\x20-\x7e]/g, '').slice(0, 100);

/**
 * A websocket for code-server. ws.ts calls this from handleUpgrade, for a path equal to /code-server or under
 * /code-server/, after it has checked (clean edition) the Access pass and setup, then the login (`login`, its id) and the
 * Origin. `deny` answers an HTTP status and closes the socket; it is used only before the 101. Never throws: an exception
 * in an 'upgrade' listener would take the whole service down.
 */
export function codeUpgrade(ctx: Ctx, req: http.IncomingMessage, socket: Duplex, head: Buffer, login: string, deny: (code: number, msg: string) => void): void {
  let upgraded = false;
  const fail = (code: number, msg: string) => { if (upgraded) socket.destroy(); else deny(code, msg); };
  try {
    const up = upstreamPath(req.url);
    if (!up) return fail(400, 'Bad Request');
    const no = pathRefusal(up.split('?')[0]);
    if (no) return fail(no.code, no.code === 403 ? 'Forbidden' : 'Bad Request');
    const tunnels = tunnelsOf(ctx);
    const ureq = http.request({ ...codeServerTarget(), method: req.method, path: up, headers: forwardHeaders(req.headers) });
    socket.on('close', () => ureq.destroy());
    ureq.on('error', () => fail(502, 'Bad Gateway'));
    // code-server said no (or answered plain HTTP): its status goes back, then the socket closes.
    ureq.on('response', (r) => { r.resume(); fail(r.statusCode ?? 502, statusText(r.statusMessage) || 'Bad Gateway'); });
    ureq.on('upgrade', (r, upSocket, upHead) => {
      try {
        upSocket.on('error', () => socket.destroy());
        // The login may have ended while code-server answered: then nothing is joined.
        let live = false;
        try { live = !!ctx.auth.getSession(login, Date.now(), false); } catch { /* treat as ended */ }
        if (socket.destroyed || !live) { upSocket.destroy(); return fail(401, 'Unauthorized'); }
        upgraded = true;
        let raw = `HTTP/1.1 101 ${statusText(r.statusMessage) || 'Switching Protocols'}\r\n`;
        for (let i = 0; i < r.rawHeaders.length; i += 2) {
          const [k, v] = [r.rawHeaders[i], r.rawHeaders[i + 1]];
          if (/^set-cookie$/i.test(k) && !keepUpstreamCookie(v, isClean())) continue;
          if (/^service-worker-allowed$/i.test(k)) continue;
          raw += `${k}: ${v}\r\n`;
        }
        socket.write(raw + '\r\n');
        if (upHead.length) socket.write(upHead);
        if (head.length) upSocket.write(head);
        upSocket.pipe(socket); socket.pipe(upSocket);
        socket.on('error', () => upSocket.destroy());
        socket.on('close', () => upSocket.destroy()); upSocket.on('close', () => socket.destroy());
        tunnels.socks.set(socket, login);
        socket.on('close', () => tunnels.socks.delete(socket));
      } catch { upSocket.destroy(); socket.destroy(); }
    });
    ureq.end();
  } catch { fail(400, 'Bad Request'); }
}

/**
 * The HTTP side: /code-server and /code-server/*, every method, in a context of its own whose only body parser leaves the
 * body unread, so uploads stream straight on to code-server (never held in memory, never cut at CodeWorks' body limit).
 * app.ts doesn't check the login for these paths (they aren't /api), so serve() does. Also ends open tunnels on close.
 */
export async function registerCodeProxy(app: FastifyInstance, ctx: Ctx): Promise<void> {
  tunnelsOf(ctx);
  app.addHook('preClose', async () => endTunnels(ctx));
  app.addHook('onClose', async () => endTunnels(ctx));
  await app.register(async (sub) => {
    sub.removeAllContentTypeParsers();
    sub.addContentTypeParser('*', (_req, _payload, done) => done(null));
    const handler = (req: { raw: http.IncomingMessage }, reply: { hijack(): void; raw: http.ServerResponse }) => {
      reply.hijack();
      try { serve(ctx, req.raw, reply.raw); } catch { sendPage(reply.raw, 400, 'Bad request', '<h2>Bad request</h2>'); }
    };
    sub.all(CODE_PREFIX, handler);
    sub.all(`${CODE_PREFIX}/*`, handler);
  });
}
