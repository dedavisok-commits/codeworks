import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import Fastify from 'fastify';
import { WebSocket, WebSocketServer } from 'ws';
import { buildApp } from '../src/app.js';
import { attachWebSockets } from '../src/ws.js';
import { registerCodeProxy, pathRefusal, rewriteLocation, upstreamPath } from '../src/services/code/proxy.js';
import { setEditionForTests } from '../src/profile/index.js';
import type { Ctx } from '../src/ctx.js';
import { makeCtx, type TestCtx } from './testctx.js';

// The Code window's door to code-server: only a live CodeWorks login from
// CodeWorks' own page gets through, CodeWorks' cookies never reach code-server and code-server can't set them, its port
// proxies are never reachable, and an open websocket ends with its login. code-server itself is a stand-in here (`fake`).

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => unknown, what: string, ms = 5000) {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`${what}: not within ${ms} ms`); await sleep(10); }
}

interface Seen { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }
/** A stand-in code-server on a random 127.0.0.1 port: records what it got, answers by path, echoes websockets. */
function fakeCodeServer() {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
      if (req.url === '/redirect') { res.writeHead(302, { Location: '/login?to=%2F' }); res.end(); return; }
      if (req.url === '/elsewhere') { res.writeHead(302, { Location: '//evil.example/x' }); res.end(); return; }
      res.writeHead(200, {
        'Content-Type': 'text/plain',
        'Set-Cookie': ['cw_sid=planted; Path=/', '__Host-cw_sid=planted; Path=/; Secure', 'code-server-state=kept; Path=/'],
        'Service-Worker-Allowed': '/',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "default-src 'self'; frame-ancestors *",
      });
      res.end(req.method === 'POST' ? `got:${body}` : `hello ${req.url}`);
    });
  });
  const wss = new WebSocketServer({ server });
  const sockets = new Set<WebSocket>();
  let upgradeHeaders: http.IncomingHttpHeaders | null = null;
  wss.on('connection', (ws, req) => {
    upgradeHeaders = req.headers;
    sockets.add(ws);
    ws.on('message', (m) => ws.send(`echo:${String(m)}`));
    ws.on('close', () => sockets.delete(ws));
  });
  return {
    seen, sockets, server, get upgradeHeaders() { return upgradeHeaders; },
    listen: () => new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as AddressInfo).port))),
    close: () => new Promise<void>((r) => { for (const s of sockets) s.terminate(); wss.close(); server.closeAllConnections(); server.close(() => r()); }),
  };
}

/** A port nothing listens on (bound, read, closed). */
async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  const p = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return p;
}

interface Res { status: number; headers: http.IncomingHttpHeaders; body: string }
function send(port: number, path: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: opts.method ?? 'GET', headers: opts.headers }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

/** A raw upgrade: the status line code-server's door answers. */
function rawUpgrade(port: number, path: string, headers: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => {
      let h = `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: x3JJHMbDL1EzLkh9GBhXDw==\r\nSec-WebSocket-Version: 13\r\n`;
      for (const [k, v] of Object.entries(headers)) h += `${k}: ${v}\r\n`;
      sock.write(h + '\r\n');
    });
    sock.once('data', (d) => { resolve(String(d).split('\r\n')[0]); sock.destroy(); });
    sock.on('error', reject);
  });
}

let t: TestCtx;
let app: Awaited<ReturnType<typeof buildApp>>;
let port: number;
let fake: ReturnType<typeof fakeCodeServer>;
const prevPort = process.env.CODEWORKS_CODE_SERVER_PORT;
const prevCheck = process.env.CODEWORKS_LOGIN_CHECK_MS;

beforeAll(async () => {
  fake = fakeCodeServer();
  process.env.CODEWORKS_CODE_SERVER_PORT = String(await fake.listen());
  t = makeCtx([]);
  process.env.CODEWORKS_LOGIN_CHECK_MS = '50'; // the timed tunnel check, read when the proxy and ws.ts start
  app = await buildApp(t.ctx, [registerCodeProxy]);
  attachWebSockets(app, t.ctx);
  if (prevCheck === undefined) delete process.env.CODEWORKS_LOGIN_CHECK_MS; else process.env.CODEWORKS_LOGIN_CHECK_MS = prevCheck;
  await app.listen({ host: '127.0.0.1', port: 0 });
  port = (app.server.address() as AddressInfo).port;
});

afterAll(async () => {
  await app.close();
  await fake.close();
  await t.cleanup();
  if (prevPort === undefined) delete process.env.CODEWORKS_CODE_SERVER_PORT; else process.env.CODEWORKS_CODE_SERVER_PORT = prevPort;
});

afterEach(() => { fake.seen.length = 0; });

/** A fresh login of its own (so a sign-out in one test leaves the others alone). */
const login = () => { const s = t.ctx.auth.createSession(); return { id: s.id, csrf: s.csrf, cookie: `cw_sid=${s.id}` }; };

describe('code-server proxy: who gets in', () => {
  it('refuses without a CodeWorks login: 401, a small page with a sign-in link, nothing sent on', async () => {
    const r = await send(port, '/code-server/');
    expect(r.status).toBe(401);
    expect(r.headers['content-type']).toMatch(/text\/html/);
    expect(r.body).toContain('target="_top"');
    expect(r.body).not.toMatch(/\{"/); // no JSON
    expect((await send(port, '/code-server/', { headers: { cookie: 'cw_sid=made-up' } })).status).toBe(401);
    expect(fake.seen).toHaveLength(0);
  });

  it('refuses requests other pages send (same-site, cross-site), lets same-origin, typed and old browsers through', async () => {
    const { cookie } = login();
    for (const site of ['same-site', 'cross-site', 'Same-Site']) {
      expect((await send(port, '/code-server/', { headers: { cookie, 'sec-fetch-site': site } })).status).toBe(403);
    }
    expect(fake.seen).toHaveLength(0);
    for (const site of ['same-origin', 'none', '']) {
      const headers: Record<string, string> = { cookie };
      if (site) headers['sec-fetch-site'] = site;
      expect((await send(port, '/code-server/', { headers })).status).toBe(200);
    }
    // A link from another program counts as typed: it opens the editor's front page, never a file address.
    const before = fake.seen.length;
    expect((await send(port, '/code-server/stable-1/vscode-remote-resource?path=/x.html', { headers: { cookie, 'sec-fetch-site': 'none' } })).status).toBe(403);
    expect(fake.seen).toHaveLength(before);
  });

  it('a file opened through code-server\'s file address runs in a sandbox, so a repo\'s page never gets CodeWorks\' origin', async () => {
    const { cookie } = login();
    const file = await send(port, '/code-server/stable-1/vscode-remote-resource?path=/x.html', { headers: { cookie, 'sec-fetch-site': 'same-origin' } });
    expect(file.status).toBe(200);
    expect(String(file.headers['content-security-policy'])).toMatch(/(^|, )sandbox($|, )/);
    const plain = await send(port, '/code-server/', { headers: { cookie } });
    expect(String(plain.headers['content-security-policy'])).not.toContain('sandbox');
  });

  it('a code-server that takes a request and never answers gets 504, so it can\'t hold a browser connection for ever', async () => {
    const { cookie } = login();
    const silent = http.createServer(() => { /* never answers */ });
    await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r));
    const was = process.env.CODEWORKS_CODE_SERVER_PORT;
    process.env.CODEWORKS_CODE_SERVER_PORT = String((silent.address() as AddressInfo).port);
    process.env.CODEWORKS_CODE_HEADERS_MS = '150';
    try {
      expect((await send(port, '/code-server/', { headers: { cookie } })).status).toBe(504);
    } finally {
      process.env.CODEWORKS_CODE_SERVER_PORT = was;
      delete process.env.CODEWORKS_CODE_HEADERS_MS;
      silent.closeAllConnections();
      await new Promise((r) => silent.close(r));
    }
  });

  it('clean edition: nothing opens while setup is not finished', async () => {
    const back = setEditionForTests('clean');
    const bare = Fastify();
    try {
      const ctx = { auth: { hasPassword: () => false, getSession: () => ({ id: 'x', csrf: 'c' }), onLoginsChanged: () => () => {} } } as unknown as Ctx;
      await registerCodeProxy(bare, ctx);
      const r = await bare.inject({ method: 'GET', url: '/code-server/' });
      expect(r.statusCode).toBe(403);
      expect(r.body).toContain('Setup is not finished');
    } finally { back(); await bare.close(); }
    expect(fake.seen).toHaveLength(0);
  });
});

describe('code-server proxy: what goes through', () => {
  it('streams a GET through with the path after the prefix (and "/code-server" alone as "/")', async () => {
    const { cookie } = login();
    const r = await send(port, '/code-server/static/a.js?v=1', { headers: { cookie } });
    expect(r.status).toBe(200);
    expect(r.body).toBe('hello /static/a.js?v=1');
    expect((await send(port, '/code-server', { headers: { cookie } })).body).toBe('hello /');
    expect((await send(port, '/code-server?folder=%2Fdata', { headers: { cookie } })).body).toBe('hello /?folder=%2Fdata');
    expect(fake.seen.map((s) => s.url)).toEqual(['/static/a.js?v=1', '/', '/?folder=%2Fdata']);
  });

  it('streams a POST body through unread, whatever its type (and none), past CodeWorks\' own body parsers', async () => {
    const { cookie } = login();
    const json = await send(port, '/code-server/api', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{"a":1' });
    expect(json.status).toBe(200);
    expect(json.body).toBe('got:{"a":1'); // not parsed: broken JSON is passed on as it came
    const bin = await send(port, '/code-server/upload', { method: 'POST', headers: { cookie, 'content-type': 'application/octet-stream' }, body: 'x'.repeat(200_000) });
    expect(bin.body).toBe(`got:${'x'.repeat(200_000)}`);
    const none = await send(port, '/code-server/raw', { method: 'POST', headers: { cookie, 'content-length': '3' }, body: 'abc' });
    expect(none.body).toBe('got:abc');
    const put = await send(port, '/code-server/raw', { method: 'PUT', headers: { cookie, 'content-type': 'text/plain' }, body: 'p' });
    expect(put.body).toBe('hello /raw'); // the stand-in echoes only POSTs: this PUT reached it
    expect(fake.seen.find((s) => s.method === 'PUT')?.body).toBe('p');
  });

  it('never passes on CodeWorks\' or Cloudflare\'s cookies or credentials; keeps the rest, Host and X-Forwarded-*', async () => {
    const { cookie, csrf } = login();
    await send(port, '/code-server/', { headers: {
      cookie: `a=1; ${cookie}; cw_preview_port=5173; __Host-cw_sid=z; CF_Authorization=jwt; b=2`,
      'x-cw-device': 'secret', 'x-csrf-token': csrf, authorization: 'Bearer x',
      'x-forwarded-host': 'box.lan:7443', 'x-forwarded-proto': 'https',
    } });
    const h = fake.seen[0].headers;
    expect(h.cookie).toBe('a=1; b=2');
    expect(h['x-cw-device']).toBeUndefined();
    expect(h['x-csrf-token']).toBeUndefined();
    expect(h.authorization).toBeUndefined();
    expect(h.host).toBe(`127.0.0.1:${port}`);
    expect(h['x-forwarded-host']).toBe('box.lan:7443');
    expect(h['x-forwarded-proto']).toBe('https');
    // Only CodeWorks' cookie: none at all goes on.
    await send(port, '/code-server/', { headers: { cookie } });
    expect(fake.seen[1].headers.cookie).toBeUndefined();
  });

  it('drops code-server\'s cw_* cookies and Service-Worker-Allowed, frames only for CodeWorks', async () => {
    const r = await send(port, '/code-server/', { headers: { cookie: login().cookie } });
    expect(r.headers['set-cookie']).toEqual(['code-server-state=kept; Path=/']);
    expect(r.headers['service-worker-allowed']).toBeUndefined();
    expect(r.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(r.headers['content-security-policy']).toBe("default-src 'self'; frame-ancestors 'self'");
  });

  it('rewrites a Location to code-server\'s own path back under /code-server, leaves others alone', async () => {
    const { cookie } = login();
    expect((await send(port, '/code-server/redirect', { headers: { cookie } })).headers.location).toBe('/code-server/login?to=%2F');
    expect((await send(port, '/code-server/elsewhere', { headers: { cookie } })).headers.location).toBe('//evil.example/x');
    expect(rewriteLocation('/a')).toBe('/code-server/a');
    expect(rewriteLocation('/\\evil')).toBe('/\\evil');
    expect(rewriteLocation('https://x/')).toBe('https://x/');
  });
});

describe('code-server proxy: refused paths', () => {
  it('never reaches code-server\'s port proxies, however they are spelled', async () => {
    const { cookie } = login();
    for (const p of ['/code-server/proxy/8080/', '/code-server/PROXY/8080/', '/code-server/absproxy/8080/x', '/code-server/%2Fproxy/8080/',
      '/code-server/%70roxy/8080/', '/code-server//proxy/8080/', '/code-server/proxy', '/code-server/%2fabsproxy%2f8080']) {
      expect((await send(port, p, { headers: { cookie } })).status, p).toBe(403);
    }
    expect(fake.seen).toHaveLength(0);
  });

  it('refuses bad encoding, backslashes, control characters and dot segments', async () => {
    const { cookie } = login();
    for (const p of ['/code-server/%E0%A4%A', '/code-server/a%5Cb', '/code-server/a%00b', '/code-server/a%0d%0ab', '/code-server/x/%2e%2e/proxy/1/']) {
      expect((await send(port, p, { headers: { cookie } })).status, p).toBe(400);
    }
    expect(fake.seen).toHaveLength(0);
    expect(pathRefusal('/static/out/vs/code/browser/workbench/workbench.html')).toBeNull();
    expect(pathRefusal('/stable-abc/static/proxy/x.js')).toBeNull(); // "proxy" deeper down is a plain file
    expect(upstreamPath('/code-serverX')).toBeNull();
    expect(upstreamPath('/code%2Dserver/')).toBeNull();
  });

  it('answers 502 with how to start it when code-server is not running', async () => {
    const was = process.env.CODEWORKS_CODE_SERVER_PORT;
    process.env.CODEWORKS_CODE_SERVER_PORT = String(await freePort());
    try {
      const r = await send(port, '/code-server/', { headers: { cookie: login().cookie } });
      expect(r.status).toBe(502);
      expect(r.headers['content-type']).toMatch(/text\/html/);
      expect(r.body).toContain("code-server isn't running");
      expect(r.body).toContain('sudo systemctl start codeworks-code');
    } finally { process.env.CODEWORKS_CODE_SERVER_PORT = was; }
  });
});

describe('code-server proxy: websockets', () => {
  const origin = () => `http://127.0.0.1:${port}`;
  const openWs = (cookie: string, p = '/code-server/stable-1?reconnectionToken=r') => new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${p}`, { headers: { cookie, origin: origin() } });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });

  it('refuses without a login (401), from another Origin (403), and to the port proxies (403)', async () => {
    const { cookie } = login();
    expect(await rawUpgrade(port, '/code-server/x', { Origin: origin() })).toMatch(/^HTTP\/1.1 401/);
    expect(await rawUpgrade(port, '/code-server/x', { Cookie: cookie, Origin: 'http://evil.example' })).toMatch(/^HTTP\/1.1 403/);
    expect(await rawUpgrade(port, '/code-server/x', { Cookie: cookie })).toMatch(/^HTTP\/1.1 403/); // no Origin at all
    expect(await rawUpgrade(port, '/code-server/proxy/8080/', { Cookie: cookie, Origin: origin() })).toMatch(/^HTTP\/1.1 403/);
    expect(await rawUpgrade(port, '/code-server/a%5Cb', { Cookie: cookie, Origin: origin() })).toMatch(/^HTTP\/1.1 400/);
    expect(fake.sockets.size).toBe(0);
  });

  it('a good login and Origin echoes through code-server, without CodeWorks\' cookies', async () => {
    const { cookie } = login();
    const ws = await openWs(`${cookie}; keep=1`);
    const got = new Promise<string>((r) => ws.once('message', (m) => r(String(m))));
    ws.send('hi');
    expect(await got).toBe('echo:hi');
    expect(fake.upgradeHeaders?.cookie).toBe('keep=1');
    ws.close();
  });

  it('502 on an upgrade when code-server is not running', async () => {
    const was = process.env.CODEWORKS_CODE_SERVER_PORT;
    process.env.CODEWORKS_CODE_SERVER_PORT = String(await freePort());
    try {
      expect(await rawUpgrade(port, '/code-server/x', { Cookie: login().cookie, Origin: origin() })).toMatch(/^HTTP\/1.1 502/);
    } finally { process.env.CODEWORKS_CODE_SERVER_PORT = was; }
  });

  it('cuts the tunnel at once on sign-out, leaves other logins\' open, and within the check when a login just ends', async () => {
    const a = login(), b = login();
    const wa = await openWs(a.cookie), wb = await openWs(b.cookie);
    const aClosed = new Promise<void>((r) => wa.once('close', () => r()));
    const bClosed = new Promise<void>((r) => wb.once('close', () => r()));
    await until(() => fake.sockets.size === 2, 'both tunnels open');
    // A real sign-out (POST /api/logout tells Auth.onLoginsChanged).
    const out = await send(port, '/api/logout', { method: 'POST', headers: { cookie: a.cookie, 'x-csrf-token': a.csrf, 'content-type': 'application/json' }, body: '{}' });
    expect(out.status).toBe(200);
    await aClosed;
    await until(() => fake.sockets.size === 1, 'code-server side of the tunnel closed');
    expect(wb.readyState).toBe(WebSocket.OPEN);
    // A login removed with nobody telling (it ran out): the timed check (50 ms here) cuts it.
    t.ctx.auth.destroySession(b.id);
    await bClosed;
    await until(() => fake.sockets.size === 0, 'every code-server socket closed');
  });
});
