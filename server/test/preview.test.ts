import { describe, it, expect, afterAll } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { validatePort, validateTo, stripCookies, stripFrameAncestors, startPreviewProxy, type PreviewServer } from '../src/services/previewProxy.js';
import type { Ctx } from '../src/ctx.js';

describe('preview validation', () => {
  it('validatePort', () => {
    expect(validatePort('5173')).toBe(5173);
    expect(validatePort(8080)).toBe(8080);
    for (const bad of ['80', '1023', '22', '3306', '7600', '7650', '7699', '25', '18789', '65536', '-1', '5173abc', '', 'x', '1e4', '5173.5', null]) expect(validatePort(bad), String(bad)).toBeNull();
    expect(validatePort('7700')).toBe(7700);
    expect(validatePort('8001')).toBe(8001);
    // A project's web app runs on 8000: off the deny list since 2026-10-13.
    expect(validatePort('8000')).toBe(8000);
  });
  it('validateTo accepts same-origin paths only', () => {
    expect(validateTo('/')).toBe('/');
    expect(validateTo('/a/b?c=1#d')).toBe('/a/b?c=1#d');
    for (const bad of ['', 'a', '//evil.com', 'http://evil.com', '/\\evil.com', '/\\/evil.com', '///evil.com', '/a\r\nSet-Cookie: x=1', 'javascript:alert(1)', undefined]) expect(validateTo(bad), String(bad)).toBeNull();
  });
  it('stripCookies removes only CodeWorks cookies', () => {
    expect(stripCookies('cw_sid=abc; theme=dark; cw_preview_port=5173')).toBe('theme=dark');
    expect(stripCookies('cw_sid=abc; cw_preview_port=5173')).toBeUndefined();
    expect(stripCookies(undefined)).toBeUndefined();
  });
  it('stripFrameAncestors keeps other directives', () => {
    expect(stripFrameAncestors("default-src 'self'; frame-ancestors 'none'; img-src *")).toBe("default-src 'self'; img-src *");
    expect(stripFrameAncestors("frame-ancestors 'none'")).toBe('');
  });
});

describe('preview proxy server', () => {
  let upstream: http.Server, proxy: PreviewServer;
  const ctx = { auth: { getSession: (id?: string) => (id === 'good' ? { id, csrf: 'c' } : null), onLoginsChanged: () => () => {} } } as unknown as Ctx;
  const listen = (s: http.Server) => new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as net.AddressInfo).port)));
  const call = (port: number, p: string, headers: Record<string, string> = {}) => new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p, headers }, (r) => { let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => resolve({ status: r.statusCode ?? 0, headers: r.headers, body: b })); }).on('error', reject);
  });
  afterAll(async () => { await proxy?.close(); upstream?.close(); });

  it('requires a session, redirects with a cookie, proxies, strips XFO, and 502s when nothing listens', async () => {
    let seen: http.IncomingHttpHeaders = {};
    upstream = http.createServer((req, res) => { seen = req.headers; res.writeHead(200, { 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'; img-src *" }); res.end('hello ' + req.url); });
    const upPort = await listen(upstream);
    proxy = await startPreviewProxy(ctx, { port: 0, appPort: 7600 });
    const pp = (proxy.server.address() as net.AddressInfo).port;

    expect((await call(pp, '/')).status).toBe(401);
    const auth = { cookie: 'cw_sid=good; other=1', host: 'box.lan:7444', 'x-forwarded-proto': 'https' };
    expect((await call(pp, `/__cw/port/7650?to=/`, auth)).status).toBe(400);
    expect((await call(pp, `/__cw/port/${upPort}?to=//evil.com`, auth)).status).toBe(400);
    const red = await call(pp, `/__cw/port/${upPort}?to=%2Fapp%3Fx%3D1`, auth);
    expect(red.status).toBe(302);
    expect(red.headers.location).toBe('/app?x=1');
    const sc = String(red.headers['set-cookie']);
    expect(sc).toMatch(new RegExp(`cw_preview_port=${upPort}`)); expect(sc).toMatch(/HttpOnly/); expect(sc).toMatch(/Secure/); expect(sc).toMatch(/SameSite=Lax/);

    const r = await call(pp, '/app?x=1', { ...auth, cookie: `cw_sid=good; other=1; cw_preview_port=${upPort}` });
    expect(r.status).toBe(200); expect(r.body).toBe('hello /app?x=1');
    expect(r.headers['x-frame-options']).toBeUndefined();
    expect(String(r.headers['content-security-policy'])).toContain('frame-ancestors https://box.lan:7443');
    expect(String(r.headers['content-security-policy'])).not.toContain("'none'");
    expect(seen.cookie).toBe('other=1'); expect(seen.host).toBe(`127.0.0.1:${upPort}`);

    // WebSocket upgrades need the session too, and a mismatched Origin is refused even with one.
    const raw = (headers: string) => new Promise<string>((resolve) => {
      const sock = net.connect(pp, '127.0.0.1', () => sock.write(`GET /ws HTTP/1.1\r\nHost: box.lan:7444\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: x3JJHMbDL1EzLkh9GBhXDw==\r\nSec-WebSocket-Version: 13\r\n${headers}\r\n`));
      let b = ''; sock.on('data', (d) => (b += d)); sock.on('close', () => resolve(b)); setTimeout(() => { sock.destroy(); }, 1500);
    });
    expect(await raw('')).toMatch(/^HTTP\/1.1 401/);
    expect(await raw(`Cookie: cw_sid=good; cw_preview_port=${upPort}\r\nOrigin: https://evil.example\r\n`)).toMatch(/^HTTP\/1.1 403/);

    upstream.close(); upstream.closeAllConnections();
    const down = await call(pp, '/', { ...auth, cookie: `cw_sid=good; cw_preview_port=${upPort}` });
    expect(down.status).toBe(502); expect(down.body).toContain('Nothing is listening');
  });
});

describe('preview tunnels end with their login', () => {
  const listen = (s: http.Server) => new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as net.AddressInfo).port)));
  it('cuts an open tunnel at once when logins change, and within the check when a login runs out', async () => {
    const live = new Set(['good', 'other']);
    let watcher: (() => void) | undefined;
    const ctx = { auth: {
      getSession: (id?: string) => (id && live.has(id) ? { id, csrf: 'c' } : null),
      onLoginsChanged: (fn: () => void) => { watcher = fn; return () => { watcher = undefined; }; },
    } } as unknown as Ctx;
    // An upstream that takes every upgrade and keeps the socket open.
    const up = http.createServer();
    up.on('upgrade', (_req, sock) => { sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'); });
    const upPort = await listen(up);
    const prev = process.env.CODEWORKS_LOGIN_CHECK_MS;
    process.env.CODEWORKS_LOGIN_CHECK_MS = '50';
    const px = await startPreviewProxy(ctx, { port: 0, appPort: 7600 });
    if (prev === undefined) delete process.env.CODEWORKS_LOGIN_CHECK_MS; else process.env.CODEWORKS_LOGIN_CHECK_MS = prev;
    const pp = (px.server.address() as net.AddressInfo).port;
    const open = (sid: string) => new Promise<{ sock: net.Socket; closed: Promise<void> }>((resolve, reject) => {
      const sock = net.connect(pp, '127.0.0.1', () => sock.write(`GET /ws HTTP/1.1\r\nHost: box.lan:7444\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: x3JJHMbDL1EzLkh9GBhXDw==\r\nSec-WebSocket-Version: 13\r\nCookie: cw_sid=${sid}; cw_preview_port=${upPort}\r\n\r\n`));
      const closed = new Promise<void>((r) => sock.on('close', () => r()));
      sock.once('data', (d) => (/^HTTP\/1.1 101/.test(String(d)) ? resolve({ sock, closed }) : reject(new Error(String(d)))));
    });
    try {
      const a = await open('good'), b = await open('other');
      // A sign-out: that login's tunnel goes, the other stays.
      live.delete('good'); watcher!();
      await a.closed;
      expect(b.sock.destroyed).toBe(false);
      // A login that runs out with nobody telling: the timed check (50 ms here) cuts it.
      live.delete('other');
      await b.closed;
    } finally { await px.close(); up.close(); up.closeAllConnections(); }
    expect(watcher).toBeUndefined(); // close() stopped listening
  });
});
