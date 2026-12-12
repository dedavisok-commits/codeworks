import { ownDataDir, removeOwnDataDir } from './ownDataDir.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { keepUpstreamCookie, startPreviewProxy, stripCookies, type PreviewServer } from '../src/services/previewProxy.js';
import { clearPreviewPasses, mintToken, takeToken } from '../src/services/previewPass.js';
import { buildApp } from '../src/app.js';
import { setEditionForTests } from '../src/profile/index.js';
import { setAccessDepsForTests } from '../src/lib/cfAccess.js';
import { makeCtx, type TestCtx } from './testctx.js';
import { APP_AUD, APP_HOST, PREVIEW_AUD, PREVIEW_HOST, fakeFetch, jwks, keyPair, pass, writeAccess } from './accessKeys.js';

// The preview door on a clean server (services/previewPass.ts): its own address, its own
// Cloudflare Access application, and its own cookie cw_pv standing for a live CodeWorks login, handed over through a
// one-time token. No open redirects: only paths.
const key = keyPair('kp');
const PV_PASS = pass(key, { aud: [PREVIEW_AUD] });
const APP_PASS = pass(key, { aud: [APP_AUD] });

let t: TestCtx;
let app: Awaited<ReturnType<typeof buildApp>>;
let proxy: PreviewServer;
let upstream: http.Server;
let pp = 0, upPort = 0;
let restore: () => void;
let seen: http.IncomingHttpHeaders = {};

const listen = (s: http.Server) => new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as net.AddressInfo).port)));
const call = (p: string, headers: Record<string, string> = {}, method = 'GET') => new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: pp, path: p, method, headers: { host: PREVIEW_HOST, ...headers } }, (r) => { let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => resolve({ status: r.statusCode ?? 0, headers: r.headers, body: b })); });
  req.on('error', reject);
  req.end();
});
const pvOf = (r: { headers: http.IncomingHttpHeaders }) => String(r.headers['set-cookie'] ?? '').match(/__Host-cw_pv=([^;]+)/)?.[1];
/** A cw_pv for `login` that shows the test site's port: through /api/preview-open, as CodeWorks' own page does it. */
const pvShowing = async (login = t.cookie.slice(7)) => {
  const ok = await app.inject({ method: 'GET', url: `/api/preview-open?port=${upPort}&to=%2F`, cookies: { '__Host-cw_sid': login }, headers: { 'cf-access-jwt-assertion': APP_PASS, 'sec-fetch-site': 'same-origin' } });
  const loc = new URL(String(ok.headers.location));
  return pvOf(await call(`${loc.pathname}${loc.search}`, { 'cf-access-jwt-assertion': PV_PASS }))!;
};

beforeAll(async () => {
  restore = setEditionForTests('clean');
  setAccessDepsForTests({ fetch: fakeFetch(() => jwks(key)).fn });
  writeAccess(ownDataDir);
  clearPreviewPasses();
  t = makeCtx();
  await t.ctx.auth.changePassword('a-password-for-tests', { keep: t.cookie.slice(7) }); // setup finished: the app opens
  app = await buildApp(t.ctx);
  upstream = http.createServer((req, res) => {
    seen = req.headers;
    // /cookies: a previewed site trying to set cookies for the whole domain, Cloudflare's and CodeWorks' own among them.
    const sc = req.url === '/cookies' ? ['theirs=1; Path=/', 'wide=1; Domain=example.test; Path=/', 'wide2=1; Path=/; domain=.example.test', 'CF_Authorization=forged; Path=/', '__Host-cw_sid=x; Path=/; Secure', 'cw_preview_port=22'] : undefined;
    res.writeHead(200, { 'content-security-policy': "frame-ancestors 'none'", ...(sc ? { 'set-cookie': sc } : {}) });
    res.end(`hello ${req.url}`);
  });
  upPort = await listen(upstream);
  proxy = await startPreviewProxy(t.ctx, { port: 0, appPort: 7600 });
  pp = (proxy.server.address() as net.AddressInfo).port;
});
afterAll(async () => { await proxy.close(); upstream.close(); await app.close(); await t.cleanup(); restore(); removeOwnDataDir(); });

describe('the door\'s own Cloudflare Access pass', () => {
  it('no pass 401, CodeWorks\' own pass 403 (another application), the door\'s pass gets further', async () => {
    expect((await call('/')).status).toBe(401);
    expect((await call('/', { 'cf-access-jwt-assertion': APP_PASS })).status).toBe(403);
    expect((await call('/', { 'cf-access-jwt-assertion': PV_PASS })).status).toBe(302);
  });
});

describe('handing the login over', () => {
  it('a request without cw_pv goes to CodeWorks for a pass; CodeWorks\' own cookie is not enough here', async () => {
    const r = await call('/app?x=1', { 'cf-access-jwt-assertion': PV_PASS, cookie: t.cookie });
    expect(r.status).toBe(302);
    expect(r.headers.location).toBe(`https://${APP_HOST}/api/preview-pass?to=${encodeURIComponent('/app?x=1')}`);
    const post = await call('/app', { 'cf-access-jwt-assertion': PV_PASS }, 'POST');
    expect(post.status).toBe(401);
    expect(post.headers['content-security-policy']).toBe(`frame-ancestors https://${APP_HOST}`);
    expect(post.body).toContain(`https://${APP_HOST}/`);
  });

  it('/api/preview-pass (signed in) mints a one-time token and sends the browser to the door; paths only', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/preview-pass?to=%2Fapp%3Fx%3D1', cookies: { '__Host-cw_sid': t.cookie.slice(7) }, headers: { 'cf-access-jwt-assertion': APP_PASS } });
    expect(r.statusCode).toBe(302);
    const loc = new URL(String(r.headers.location));
    expect(loc.origin).toBe(`https://${PREVIEW_HOST}`);
    expect(loc.pathname).toBe('/__cw/pass');
    expect(loc.searchParams.get('to')).toBe('/app?x=1');
    expect(loc.searchParams.get('t')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    for (const bad of ['//evil.com', 'https://evil.com', '/\\evil.com']) {
      const b = await app.inject({ method: 'GET', url: `/api/preview-pass?to=${encodeURIComponent(bad)}`, cookies: { '__Host-cw_sid': t.cookie.slice(7) }, headers: { 'cf-access-jwt-assertion': APP_PASS } });
      expect(new URL(String(b.headers.location)).searchParams.get('to'), bad).toBe('/');
    }
    expect((await app.inject({ method: 'GET', url: '/api/preview-pass?to=/', headers: { 'cf-access-jwt-assertion': APP_PASS } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/preview-pass?to=/', cookies: { '__Host-cw_sid': t.cookie.slice(7) } })).statusCode).toBe(401);
  });

  it('the door swaps the token for cw_pv once, then proxies with it; cw_pv never reaches the site', async () => {
    const tok = mintToken(t.cookie.slice(7));
    const r = await call(`/__cw/pass?t=${tok}&to=${encodeURIComponent('/app')}`, { 'cf-access-jwt-assertion': PV_PASS });
    expect(r.status).toBe(302);
    expect(r.headers.location).toBe('/app');
    const sc = String(r.headers['set-cookie']);
    expect(sc).toMatch(/HttpOnly/); expect(sc).toMatch(/Secure/); expect(sc).toMatch(/SameSite=Lax/); expect(sc).toMatch(/Path=\//);
    expect(sc).not.toMatch(/cw_preview_port/); // a plain pass never picks the port
    const pv = pvOf(r)!;
    expect(pv).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(pv).not.toBe(tok);
    // Used once only.
    expect((await call(`/__cw/pass?t=${tok}&to=/`, { 'cf-access-jwt-assertion': PV_PASS })).status).toBe(403);
    // A plain pass shows no port yet (409), and a port cookie, which a previewed site could plant for the whole domain,
    // picks nothing on a clean server; the port comes only with the pass from /api/preview-open (pvShowing).
    expect((await call('/app', { 'cf-access-jwt-assertion': PV_PASS, cookie: `__Host-cw_pv=${pv}; cw_preview_port=${upPort}` })).status).toBe(409);
    const shown = await pvShowing();
    const page = await call('/app', { 'cf-access-jwt-assertion': PV_PASS, 'cf-access-authenticated-user-email': 'c@x.com', 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '1.2.3.4', cookie: `__Host-cw_pv=${shown}; cw_preview_port=1; theirs=1; CF_Authorization=jwt; __Host-cw_sid=${t.cookie.slice(7)}` });
    expect(page.status).toBe(200);
    expect(page.body).toBe('hello /app');
    expect(seen.cookie).toBe('theirs=1');
    // Nothing of Cloudflare's or CodeWorks' sign-in reaches the site being built.
    for (const k of Object.keys(seen)) expect(k, k).not.toMatch(/^(cf-|x-forwarded-)/);
    expect(page.headers['content-security-policy']).toBe(`frame-ancestors https://${APP_HOST}`);
    expect(stripCookies('__Host-cw_pv=x; a=1; CF_Authorization=jwt; __Host-cw_sid=s')).toBe('a=1');
  });

  it('a previewed site can set its own cookies, never one for the whole domain, Cloudflare\'s or CodeWorks\' own', async () => {
    const pv = await pvShowing();
    const r = await call('/cookies', { 'cf-access-jwt-assertion': PV_PASS, cookie: `__Host-cw_pv=${pv}` });
    expect(r.status).toBe(200);
    expect(r.headers['set-cookie']).toEqual(['theirs=1; Path=/']);
    // At home only CodeWorks' own names are dropped, as before.
    expect(keepUpstreamCookie('wide=1; Domain=example.test', false)).toBe(true);
    expect(keepUpstreamCookie('cw_sid=x', false)).toBe(false);
    expect(keepUpstreamCookie('domainy=1; Path=/', true)).toBe(true);
  });

  it('/api/preview-pass answers the door\'s hand-over (a same-site navigation) but no same-site fetch', async () => {
    const ask = (h: Record<string, string>) => app.inject({ method: 'GET', url: '/api/preview-pass?to=%2F', cookies: { '__Host-cw_sid': t.cookie.slice(7) }, headers: { 'cf-access-jwt-assertion': APP_PASS, ...h } });
    expect((await ask({ 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' })).statusCode).toBe(302);
    expect((await ask({ 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' })).statusCode).toBe(302);
    for (const mode of ['cors', 'no-cors', 'same-origin']) expect((await ask({ 'sec-fetch-site': 'same-site', 'sec-fetch-mode': mode })).statusCode, mode).toBe(403);
    expect((await ask({ 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' })).statusCode).toBe(302);
  });

  it('the pass bridge never lands on the door\'s own /__cw/ addresses (a crafted link can\'t re-point the port)', async () => {
    for (const bad of [`/__cw/port/${upPort}?to=/app`, `/./__cw/port/${upPort}`, '/__CW/port/3306', '/__cw/pass?t=x', '/__cw']) {
      const a = await app.inject({ method: 'GET', url: `/api/preview-pass?to=${encodeURIComponent(bad)}`, cookies: { '__Host-cw_sid': t.cookie.slice(7) }, headers: { 'cf-access-jwt-assertion': APP_PASS } });
      expect(new URL(String(a.headers.location)).searchParams.get('to'), bad).toBe('/');
      const d = await call(`/__cw/pass?t=${mintToken(t.cookie.slice(7))}&to=${encodeURIComponent(bad)}`, { 'cf-access-jwt-assertion': PV_PASS });
      expect(d.headers.location, bad).toBe('/');
    }
    // A /__cw/port request without cw_pv is sent for a pass that comes back to "/", never to /__cw/port.
    const r = await call(`/__cw/port/${upPort}?to=/app`, { 'cf-access-jwt-assertion': PV_PASS });
    expect(r.headers.location).toBe(`https://${APP_HOST}/api/preview-pass?to=${encodeURIComponent('/')}`);
  });

  it('on the door, /__cw/port picks nothing at all: same-site (the previewed site via the bridge), same-origin, cross-site, none given, and none (a pushState to it, then a reload, looks typed)', async () => {
    const pv = pvOf(await call(`/__cw/pass?t=${mintToken(t.cookie.slice(7))}&to=/`, { 'cf-access-jwt-assertion': PV_PASS }))!;
    for (const site of ['same-site', 'same-origin', 'cross-site', undefined, 'none']) {
      const h: Record<string, string> = { 'cf-access-jwt-assertion': PV_PASS, cookie: `__Host-cw_pv=${pv}` };
      if (site) h['sec-fetch-site'] = site;
      const r = await call(`/__cw/port/${upPort}?to=/app`, h);
      expect(r.status, String(site)).toBe(403);
      expect(String(r.headers['set-cookie'] ?? '')).not.toMatch(/cw_preview_port/);
    }
  });

  it('/api/preview-open: only CodeWorks\' own page (or a typed address) gets a token that picks the port, and it does', async () => {
    const ask = (site: string | undefined, q = `port=${upPort}&to=%2Fapp`) => app.inject({
      method: 'GET', url: `/api/preview-open?${q}`, cookies: { '__Host-cw_sid': t.cookie.slice(7) },
      headers: { 'cf-access-jwt-assertion': APP_PASS, ...(site ? { 'sec-fetch-site': site } : {}) },
    });
    for (const site of ['same-site', 'cross-site', undefined]) expect((await ask(site)).statusCode, String(site)).toBe(403);
    expect((await ask('same-origin', 'port=22&to=/')).statusCode).toBe(400);
    expect((await ask('same-origin', 'port=7600&to=/')).statusCode).toBe(400);
    const ok = await ask('same-origin', `port=${upPort}&to=${encodeURIComponent('/__cw/port/3306')}`);
    expect(ok.statusCode).toBe(302);
    const loc = new URL(String(ok.headers.location));
    expect(`${loc.origin}${loc.pathname}`).toBe(`https://${PREVIEW_HOST}/__cw/pass`);
    expect(loc.searchParams.get('to')).toBe('/');
    const door = await call(`${loc.pathname}${loc.search}`, { 'cf-access-jwt-assertion': PV_PASS });
    expect(door.status).toBe(302);
    const sc = String(door.headers['set-cookie']);
    expect(sc).toMatch(/__Host-cw_pv=/);
    expect(sc).not.toMatch(/cw_preview_port/); // the port is kept with the pass on the server, never in a cookie
    expect((await call('/', { 'cf-access-jwt-assertion': PV_PASS, cookie: `__Host-cw_pv=${pvOf(door)}` })).body).toBe('hello /');
    // Signed out: no token.
    expect((await app.inject({ method: 'GET', url: `/api/preview-open?port=${upPort}`, headers: { 'cf-access-jwt-assertion': APP_PASS, 'sec-fetch-site': 'same-origin' } })).statusCode).toBe(401);
  });

  it('an expired or made-up token, and a bad path, never let anything through or out', async () => {
    const old = mintToken(t.cookie.slice(7), Date.now() - 61_000);
    expect(takeToken(old)).toBeNull();
    expect((await call(`/__cw/pass?t=${mintToken(t.cookie.slice(7), Date.now() - 61_000)}&to=/`, { 'cf-access-jwt-assertion': PV_PASS })).status).toBe(403);
    expect((await call('/__cw/pass?t=made-up&to=/', { 'cf-access-jwt-assertion': PV_PASS })).status).toBe(403);
    for (const bad of ['//evil.com', 'https://evil.com', '/\\evil.com']) {
      const r = await call(`/__cw/pass?t=${mintToken(t.cookie.slice(7))}&to=${encodeURIComponent(bad)}`, { 'cf-access-jwt-assertion': PV_PASS });
      expect(r.headers.location, bad).toBe('/');
    }
    // A token for a login that has ended.
    const gone = t.ctx.auth.createSession();
    const tok = mintToken(gone.id);
    t.ctx.auth.destroySession(gone.id);
    expect((await call(`/__cw/pass?t=${tok}&to=/`, { 'cf-access-jwt-assertion': PV_PASS })).status).toBe(403);
  });

  it('cw_pv stops working the moment its login ends', async () => {
    const s = t.ctx.auth.createSession();
    const pv = await pvShowing(s.id);
    expect((await call('/app', { 'cf-access-jwt-assertion': PV_PASS, cookie: `__Host-cw_pv=${pv}` })).status).toBe(200);
    t.ctx.auth.destroySession(s.id);
    const after = await call('/app', { 'cf-access-jwt-assertion': PV_PASS, cookie: `__Host-cw_pv=${pv}` });
    expect(after.status).toBe(302);
    expect(after.headers.location).toMatch(/\/api\/preview-pass/);
  });

  it('live connections need the door\'s pass, cw_pv and the door\'s own origin', async () => {
    const pv = await pvShowing();
    const raw = (headers: Record<string, string>) => new Promise<string>((resolve) => {
      const sock = net.connect(pp, '127.0.0.1', () => {
        sock.write(`GET /hmr HTTP/1.1\r\nHost: ${PREVIEW_HOST}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`);
      });
      let b = '';
      sock.on('data', (d) => { b += d; });
      sock.on('close', () => resolve(b.split('\r\n')[0]));
      sock.on('error', () => resolve(b.split('\r\n')[0]));
    });
    expect(await raw({ cookie: `__Host-cw_pv=${pv}; cw_preview_port=${upPort}` })).toMatch(/401/);
    expect(await raw({ 'cf-access-jwt-assertion': PV_PASS, cookie: `cw_preview_port=${upPort}; ${t.cookie}` })).toMatch(/401/);
    expect(await raw({ 'cf-access-jwt-assertion': PV_PASS, cookie: `__Host-cw_pv=${pv}; cw_preview_port=${upPort}`, Origin: 'https://evil.example' })).toMatch(/403/);
    expect(await raw({ 'cf-access-jwt-assertion': APP_PASS, cookie: `__Host-cw_pv=${pv}; cw_preview_port=${upPort}` })).toMatch(/403/);
  });
});
