import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import multipart from '@fastify/multipart';
import fs from 'node:fs';
import net from 'node:net';
import { loginCookie, SESSION_TTL_MS, safeEqual } from './lib/auth.js';
import type { Ctx } from './ctx.js';
import { PROXY_SECRET, WEB_DIST } from './config.js';
import { isClean } from './profile/index.js';
import { checkDoor, doorMode, frontDoorMarker, isStandalone } from './lib/door.js';
import { readSetup, setupPending, setupRouteAllowed } from './lib/setup.js';

import authRoutes from './routes/auth.js';
import setupRoutes from './routes/setup.js';
import hookRoutes from './routes/hooks.js';
import sessionRoutes from './routes/sessions.js';
import eventRoutes from './routes/events.js';

export type RoutePlugin = (app: FastifyInstance, ctx: Ctx) => Promise<void>;

/** The Code window's editor extension's two routes: each checks it comes from this server with the editor key itself
 *  (routes/editor.ts editorRefusal). */
const EDITOR_ROUTES = ['/api/editor/report', '/api/editor/ask'];
/** Routes reachable without a browser session (they authenticate another way). /api/edition says only which edition
 *  this is, the owner's name, the version and, on a clean server, how far setup is (routes/setup.ts). */
const PUBLIC = new Set(['/api/login', '/api/hooks', '/api/mod/usage', '/api/mod/note', '/api/mod/status', '/api/mod/board', '/api/health', ...EDITOR_ROUTES]);
/** Clean edition only: the Welcome page's first step, which makes the login (routes/setup.ts), on a rented server only (a
 *  standalone install makes its first account on the command line: lib/door.ts isStandalone), and the edition. */
const CLEAN_PUBLIC = new Set(['/api/setup/welcome', '/api/edition']);
const cleanPublic = (route: string) => CLEAN_PUBLIC.has(route) && (route !== '/api/setup/welcome' || !isStandalone());
/** The local routes that never need Cloudflare's pass: the hook ingest and the bridge mod's own routes (each checks
 *  that it comes from this server and carries the hook token), the editor extension's (the editor key), and the health
 *  check. */
const isLocalIngest = (route: string, path: string) => path === route && (route === '/api/hooks' || route === '/api/health' || route.startsWith('/api/mod/') || EDITOR_ROUTES.includes(route));
/** The paths only programs on the server may use (whatever route they match, encodings decoded): the hook ingest, the bridge
 *  mod's routes and the editor extension's. A visit through a door to any of them is refused (app.ts, lib/door.ts). */
export const isLocalPath = (path: string) => {
  const p = path.replace(/\/+/g, '/').toLowerCase();
  return p === '/api/hooks' || p === '/api/hooks/' || p.startsWith('/api/mod/') || p.startsWith('/api/editor/') || p === '/api/mod' || p === '/api/editor';
};
/** While setup is not finished (clean edition), the only routes the Welcome page's own login may use besides the
 *  public ones; /api/claude-login/* only at the Sign in to Claude step. */
const SETUP_LOGIN = new Set(['/api/me', '/api/setup/password', '/api/setup/claude-done', '/api/setup/name']);
/** Clean edition: the two routes that try a password with no login yet. They take only a JSON body (see sameSiteRefusal). */
const JSON_ONLY = new Set(['/api/login', '/api/setup/welcome']);

/**
 * Clean edition: why an /api request must be refused before any route sees it (so before a sign-in or a temporary-password
 * try is counted), or null. Every client server is a subdomain of one domain, and so is its preview address, so a
 * previewed site (or another client's server) is "same-site" to the browser and its Cloudflare pass and cookies go along
 * with what it sends. Such a page could otherwise send blind no-cors POSTs to /api/login or /api/setup/welcome and lock
 * the owner out, or use up the temporary password's 5 tries.
 * - Sec-Fetch-Site same-site or cross-site: refused, except a navigation to GET /api/preview-pass (the preview door sends
 *   the browser there: services/previewPass.ts). /api/preview-open refuses those too, itself (routes/setup.ts).
 * - POST /api/login and /api/setup/welcome take only Content-Type application/json, which a page on another address can
 *   only send after a CORS check this server never answers, so it never gets sent.
 * - No Sec-Fetch-Site at all is let through: every browser of the last years sends it on https, programs on the server
 *   itself never come through the Tunnel and have no pass, and the JSON-only rule above still holds for them.
 */
export function sameSiteRefusal(req: FastifyRequest, route: string, path: string): { code: number; error: string } | null {
  const h = (k: string) => { const v = req.headers[k]; return (Array.isArray(v) ? v[0] : v ?? '').trim().toLowerCase(); };
  const site = h('sec-fetch-site');
  if (site === 'same-site' || site === 'cross-site') {
    const doorHandOver = req.method === 'GET' && route === '/api/preview-pass' && path === route && h('sec-fetch-mode') === 'navigate';
    if (!doorHandOver) return { code: 403, error: 'Open CodeWorks itself: other pages cannot use it.' };
  }
  if (req.method === 'POST' && JSON_ONLY.has(route)) {
    if (h('content-type').split(';')[0].trim() !== 'application/json') return { code: 415, error: 'Send the sign-in as JSON.' };
  }
  return null;
}

/** Home edition: the routes that try the password (and so count toward its lockouts). */
const HOME_TRY_ROUTES = new Set(['/api/login', '/api/password']);

/**
 * Home edition: why a password try must be refused before it is counted, or null. The Preview window's door
 * (https://<box>:7444) shares the app's host name, so a page being previewed there is "same-site" to CodeWorks
 * (https://<box>:7443) and the browser lets it send blind no-cors POSTs, which Apache stamps as coming from a
 * device: 5 would lock that device's sign-in and 20 every device's. So POST /api/login and /api/password take only a
 * request CodeWorks' own page sent: never Sec-Fetch-Site same-site or cross-site, and only an application/json body (which
 * another page can only send after a CORS check this server never answers). The sign-in page, the phone page and
 * Settings' password change all send JSON from CodeWorks' own address, whichever name or address it was opened under.
 */
export function homeTryRefusal(req: FastifyRequest, route: string, path: string): { code: number; error: string } | null {
  if (req.method !== 'POST' || path !== route || !HOME_TRY_ROUTES.has(route)) return null;
  const h = (k: string) => { const v = req.headers[k]; return (Array.isArray(v) ? v[0] : v ?? '').trim().toLowerCase(); };
  const site = h('sec-fetch-site');
  if (site === 'same-site' || site === 'cross-site') return { code: 403, error: 'Open CodeWorks itself: other pages cannot use it.' };
  if (h('content-type').split(';')[0].trim() !== 'application/json') return { code: 415, error: 'Send the sign-in as JSON.' };
  return null;
}

declare module 'fastify' {
  interface FastifyRequest { cwSession?: { id: string; csrf: string; testRun?: true } }
}

export function isLocalSocket(req: FastifyRequest): boolean {
  const a = req.socket.remoteAddress ?? '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

/** A request Apache relayed from one of the trusted devices (never the box itself): it carries the proxy
 *  secret, which Apache sets only for them and strips from anything a client sent (see config.ts PROXY_SECRET). Only
 *  such a request may try the password at POST /api/login; it never skips the password. */
export function isSignInDevice(req: FastifyRequest): boolean {
  // Never on a clean server: behind its Tunnel every visit comes from 127.0.0.1, which must not count as anything.
  if (isClean()) return false;
  const h = req.headers['x-cw-device'];
  return isLocalSocket(req) && typeof h === 'string' && safeEqual(h, PROXY_SECRET);
}

/**
 * The address a sign-in's tries are counted against. At home, Apache's X-Forwarded-For (req.ip). On a clean server behind
 * Cloudflare every visit comes through the Tunnel, so the visitor's own address is Cloudflare's Cf-Connecting-Ip, which
 * means something only because the request's Access pass was checked first (app.ts). Behind a private door (lib/door.ts),
 * Apache's X-Forwarded-For again, trusted because the door's stamp and Apache's connection were checked first: each tailnet
 * device has its own count; through an SSH tunnel every visit is 127.0.0.1.
 */
export function clientIp(req: FastifyRequest): string {
  if (isClean() && doorMode() === 'cloudflare') {
    const h = req.headers['cf-connecting-ip'];
    const v = (Array.isArray(h) ? h[0] : h)?.trim();
    if (v && net.isIP(v)) return v;
  }
  return req.ip;
}

/** The decoded path and matched route of a request, or null when the path can't be decoded. */
function pathOf(req: FastifyRequest): { path: string; route: string; isApi: boolean } | null {
  let path: string;
  try { path = decodeURIComponent(req.url.split('?')[0]); } catch { return null; }
  const route = req.routeOptions?.url ?? '';
  const isApi = route.startsWith('/api/') || path.replace(/\/+/g, '/').toLowerCase().startsWith('/api/');
  return { path, route, isApi };
}

/** buildApp's options. webDist: the built web app's folder (default WEB_DIST); nothing is served from it when it is missing. */
export interface AppOptions { webDist?: string }

export async function buildApp(ctx: Ctx, extra: RoutePlugin[] = [], opts: AppOptions = {}): Promise<FastifyInstance> {
  const webDist = opts.webDist ?? WEB_DIST;
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? 'info', redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-csrf-token"]', 'req.headers["x-cw-door"]', 'req.headers["x-heartbeat"]', 'req.headers["cf-access-jwt-assertion"]'] },
    bodyLimit: 32 * 1024 * 1024,
    trustProxy: '127.0.0.1',
  });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 25 * 1024 * 1024, files: 1 } }); // the /drop route raises its own limits

  // Clean edition: every visit must come through the server's door (lib/door.ts: Cloudflare Access's pass, or a private
  // door's stamp from Apache), the page itself and its files included, before anything else is looked at. Only the local
  // ingest routes and the health check skip it, and those refuse anything that came through a door, whatever the door
  // (Apache refuses them too; this keeps the refusal from resting on Apache alone).
  app.addHook('onRequest', async (req, reply) => {
    if (!isClean()) return;
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    const p = pathOf(req);
    if (!p) return reply.code(400).send({ error: 'Bad path' });
    if (p.isApi && isLocalPath(p.path) && frontDoorMarker(req.headers)) {
      req.log.warn('refused: a program-only route asked from outside the server');
      return reply.code(403).send({ error: 'Only programs on this server may use this.' });
    }
    if (p.route && isLocalIngest(p.route, p.path)) return;
    const r = await checkDoor(req, 'app');
    if (r.ok) {
      // Pages on other addresses of the same domain (a previewed site, another client's server) are refused here, before
      // any route counts a try (sameSiteRefusal).
      const no = p.isApi ? sameSiteRefusal(req, p.route, p.path) : null;
      if (no) { req.log.warn({ code: no.code }, 'refused: request from another page'); return reply.code(no.code).send({ error: no.error }); }
      return;
    }
    req.log.warn({ code: r.code }, 'refused: not through the door');
    reply.header('Cache-Control', 'no-store');
    if (p.isApi) return reply.code(r.code).send({ error: r.message });
    return reply.code(r.code).type('text/plain; charset=utf-8').send(r.message);
  });

  app.addHook('onRequest', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    // Decide on the route the router actually matched, and on the *decoded* path, so encodings such as
    // /%61pi/sessions can't slip past the gate (the router decodes %xx before matching). Deny by default.
    const p = pathOf(req);
    if (!p) return reply.code(400).send({ error: 'Bad path' });
    const { path, route, isApi } = p;
    if (!isApi) return;
    // Home: a password try another page sent is refused before anything counts it (homeTryRefusal). A clean server refused
    // such requests already, in the hook above (sameSiteRefusal).
    if (!isClean() && route === '/api/login') {
      const no = homeTryRefusal(req, route, path);
      if (no) { req.log.warn({ code: no.code }, 'refused: password try from another page'); return reply.code(no.code).send({ error: no.error }); }
    }
    // /api/mod/*: the bridge mod's own routes, each checking the hook token itself (Apache also refuses them from outside), and
    // the one core exception, POST /api/mod/heartbeat (routes/heartbeat.ts), which a scheduled job with no session key calls and
    // which is authenticated by its own per-job token.
    // A new one must not need adding here: /api/mod/checklist was missed once and every call got 401.
    if (route && (PUBLIC.has(route) || (isClean() && cleanPublic(route)) || route.startsWith('/api/mod/')) && path === route) return;
    // Every device needs a session from POST /api/login: the Apache stamp no longer makes one.
    const sess = ctx.auth.getSession(req.cookies[loginCookie()]);
    if (!sess) return reply.code(401).send({ error: 'Not logged in' });
    if (sess.renewed) reply.setCookie(loginCookie(), sess.id, { path: '/', httpOnly: true, secure: true, sameSite: 'strict', maxAge: SESSION_TTL_MS / 1000 });
    req.cwSession = { id: sess.id, csrf: sess.csrf, ...(sess.testRun ? { testRun: true as const } : {}) };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const token = String(req.headers['x-csrf-token'] ?? '');
      if (!safeEqual(token, sess.csrf)) return reply.code(403).send({ error: 'Bad CSRF token' });
    }
    // Home: Settings' password change tries the current password too (after the login and CSRF checks, which a blind
    // request from another page never passes anyway).
    if (!isClean() && route === '/api/password') {
      const no = homeTryRefusal(req, route, path);
      if (no) { req.log.warn({ code: no.code }, 'refused: password try from another page'); return reply.code(no.code).send({ error: no.error }); }
    }
  });

  // Clean edition, setup not finished (lib/setup.ts): nothing opens but the Welcome page's own steps, even with a login,
  // and only for the login the Welcome page made. POST /api/login goes on to its route, which takes the owner's own password
// only once it is picked (the Sign in to Claude and first-name steps), so a lost Welcome login can be made again.
  app.addHook('onRequest', async (req, reply) => {
    if (!isClean()) return;
    const p = pathOf(req);
    if (!p || !p.isApi) return;
    const { path, route } = p;
    if (route && isLocalIngest(route, path)) return;
    if (!setupPending(() => ctx.auth.hasPassword())) return;
    if (path === route && (route === '/api/edition' || route === '/api/login' || cleanPublic(route))) return;
    const s = readSetup();
    const sid = req.cwSession?.id;
    const mine = !!(s && s !== 'broken' && s.sessionId && sid && safeEqual(sid, s.sessionId));
    if (mine && path === route && (SETUP_LOGIN.has(route) || (typeof s === 'object' && s?.stage === 'claude' && route.startsWith('/api/claude-login/'))
      || (typeof s === 'object' && s !== null && setupRouteAllowed(s.stage, route)))) return;
    return reply.code(403).send({ error: 'Setup not finished' });
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    // Hook ingest must never fail visibly, even on unparseable bodies.
    if (req.url.startsWith('/api/hooks')) return reply.code(200).type('application/json').send('{}');
    const code = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
    if (code >= 500) {
      ctx.health.lastError = { message: `${req.method} ${req.url.split('?')[0]}: ${err.message}`, at: Date.now() };
      req.log.error(err);
    }
    reply.code(code).send({ error: err.message });
  });

  app.get('/api/health', async () => ({ ok: true }));

  for (const plugin of [authRoutes, setupRoutes, hookRoutes, sessionRoutes, eventRoutes, ...extra]) await plugin(app, ctx);

  if (fs.existsSync(webDist)) {
    await app.register(fastifyStatic, {
      root: webDist, index: false, wildcard: true,
      setHeaders: (reply, file) => reply.header('Cache-Control', file.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'),
    });
    app.get('/', (_req, reply) => reply.header('Cache-Control', 'no-cache').sendFile('index.html'));
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/ws')) return reply.code(404).send({ error: 'Not found' });
      return reply.type('text/html').header('Cache-Control', 'no-cache').sendFile('index.html');
    });
  }
  return app;
}
