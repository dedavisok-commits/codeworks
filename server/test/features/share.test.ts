import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { featureOn, loadFeatures, stopFeatures, startFeatureServices } from '../../src/features/loader.js';
import { feature } from '../../src/features/share/index.js';
import {
  DEFAULT_MINUTES, EXPOSURE_PATHS, confirmVerdict, emailProblem, exposureProblems, knowsAllowedMail, knowsMetrics, linkIn, minutesOf, type Answer, type LinkAnswer,
} from '../../src/features/share/rules.js';
import { BROWSER_UA, ShareManager, ShareRefusal, setManager, type ShareDeps } from '../../src/features/share/manager.js';
import { insert, migrate, open, ofProject, stores, get } from '../../src/features/share/store.js';
import { shareRoutes } from '../../src/features/share/routes.js';
import { isSourceCheckout, notHereWhy } from '../../src/features/share/here.js';
import { blockedWhy, socketFromSs, startForwarder, upstreamHeaders, type Forwarder } from '../../src/features/share/forwarder.js';
import { cloudflaredHelp, findBwrap, sandboxArgs, setCloudflaredForTests, startTunnel, supportsAllowedMail, tunnelArgv } from '../../src/features/share/tunnel.js';
import { browserHeaders, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { writeAccess } from '../accessKeys.js';

// Share (no Publish): the rules, the checks that fail closed, where Share may work at all, Share's forwarder in front of
// the dev server (treated as possibly hostile), the link's life in the manager (stand-ins for the port list, the dev server,
// cloudflared and the outside check), cloudflared's sandbox with a stand-in script, the routes and the installer step. Nothing
// here runs the real cloudflared or opens a tunnel.
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(f: () => boolean, ms = 3000): Promise<void> { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error('timed out'); await wait(10); } }
const ACCESS: LinkAnswer = { status: 302, location: 'https://myteam.cloudflareaccess.com/cdn-cgi/access/login/brave-ocean.trycloudflare.com?redirect_url=%2F' };

describe('rules', () => {
  it('takes one plain email address and nothing that could read as a flag or a second address', () => {
    expect(emailProblem(' Friend.Name+x@Example.COM ')).toEqual({ email: 'Friend.Name+x@example.com' });
    for (const bad of ['', 'friend', '-x@example.com', 'a@b', 'a b@example.com', 'a@example.com,b@example.com', '"a"@example.com', 'a..b@example.com', 'a.@example.com', '<a@example.com>', 'a@-example.com', 42, null])
      expect(emailProblem(bad)).toHaveProperty('problem');
    expect(emailProblem(`${'a'.repeat(250)}@example.com`)).toHaveProperty('problem');
  });
  it('takes only the lengths offered, an hour by default', () => {
    expect(minutesOf(undefined)).toBe(DEFAULT_MINUTES);
    expect(minutesOf(15)).toBe(15);
    expect(minutesOf(240)).toBe(240);
    for (const bad of [0, 30, 241, 600, '60', 60.5]) expect(minutesOf(bad)).toBeNull();
  });
  it('reads the quick tunnel link from cloudflared\'s output, never its API address', () => {
    expect(linkIn('2026-11-09T10:00:00Z INF |  https://brave-ocean-tide-lamp.trycloudflare.com                    |')).toBe('https://brave-ocean-tide-lamp.trycloudflare.com');
    expect(linkIn('Requesting new quick Tunnel on https://api.trycloudflare.com...')).toBeNull();
    expect(linkIn('https://evil.trycloudflare.com.example.net')).toBeNull();
    expect(linkIn('nothing here')).toBeNull();
  });
  it('knows --allowed-mail and --metrics only from the program\'s own help', () => {
    expect(knowsAllowedMail('   --allowed-mail value   Email addresses that may open the link')).toBe(true);
    expect(knowsAllowedMail('   --url value   Connect to the local webserver')).toBe(false);
    expect(knowsMetrics('   --metrics value   Listen address for metrics')).toBe(true);
    expect(knowsMetrics('   --metrics-update-freq')).toBe(false);
  });
  it('flags files a dev server must not hand out, and lets a single-page app\'s page through', () => {
    const page: Answer = { status: 200, contentType: 'text/html', body: '<!doctype html><html><script>x = 1</script></html>' };
    expect(exposureProblems(EXPOSURE_PATHS.map((p) => ({ path: p.path, answer: page })))).toEqual([]);
    const env: Answer = { status: 200, contentType: 'application/octet-stream', body: 'APP_NAME=demo\nDB_PASSWORD=hunter2\n' };
    const git: Answer = { status: 200, contentType: 'text/plain', body: '[core]\n\trepositoryformatversion = 0\n' };
    const found = exposureProblems([{ path: '/.env', answer: env }, { path: '/.git/config', answer: git }, { path: '/.git/HEAD', answer: { status: 404, contentType: 'text/plain', body: 'ref: refs/heads/main' } }, { path: '/.npmrc', answer: null }]);
    expect(found).toEqual(['/.env: the .env file (settings and keys)', '/.git/config: the git settings (.git/config)']);
  });
  it('cuts long text before any pattern runs (1 MB in well under a second)', () => {
    const big: Answer = { status: 200, contentType: 'text/plain', body: `${'a'.repeat(1024 * 1024)}=` };
    const t0 = Date.now();
    exposureProblems(EXPOSURE_PATHS.map((p) => ({ path: p.path, answer: big })));
    linkIn('https://'.repeat(200_000));
    blockedWhy(`/${'a%'.repeat(500_000)}`);
    blockedWhy(`/${'a/'.repeat(500_000)}`);
    expect(Date.now() - t0).toBeLessThan(1000);
  });
  it('keeps a link only for a 302/303 to <name>.cloudflareaccess.com/cdn-cgi/access/ that never reached the forwarder', () => {
    expect(confirmVerdict(ACCESS, false)).toBe('protected');
    expect(confirmVerdict({ ...ACCESS, status: 303 }, false)).toBe('protected');
    expect(confirmVerdict(ACCESS, true)).toBe('refused'); // the nonce reached the forwarder: the link let it through
    expect(confirmVerdict(null, false)).toBe('unknown');
    for (const bad of [
      { status: 200, location: null }, { status: 301, location: ACCESS.location }, { status: 307, location: ACCESS.location },
      { status: 302, location: '/cdn-cgi/access/login/x' }, { status: 302, location: 'https://brave-ocean.trycloudflare.com/cdn-cgi/access/login' },
      { status: 302, location: 'https://myteam.cloudflareaccess.com/login' }, { status: 302, location: 'http://myteam.cloudflareaccess.com/cdn-cgi/access/x' },
      { status: 302, location: 'https://evil.com/.cloudflareaccess.com/cdn-cgi/access/x' }, { status: 302, location: 'https://a.b.cloudflareaccess.com/cdn-cgi/access/x' },
      { status: 302, location: 'https://myteam.cloudflareaccess.com.evil.net/cdn-cgi/access/x' }, { status: 302, location: 'https://myteam.cloudflareaccess.com:8443/cdn-cgi/access/x' },
      { status: 302, location: 'https://u:p@myteam.cloudflareaccess.com/cdn-cgi/access/x' }, { status: 403, location: null }, { status: 502, location: null },
    ]) expect(confirmVerdict(bad, false), JSON.stringify(bad)).toBe('refused');
  });
  it("keeps a link that answers with Cloudflare's quick-tunnel sign-in (as the real test server's link did, 2026-12-07)", () => {
    const QUICK: LinkAnswer = { status: 302, location: 'https://login.trycloudflare.com/authorize?state=abc&redirect=%2Fcw-share-check-1' };
    expect(confirmVerdict(QUICK, false)).toBe('protected');
    expect(confirmVerdict({ ...QUICK, status: 303 }, false)).toBe('protected');
    expect(confirmVerdict(QUICK, true)).toBe('refused');
    for (const bad of [
      { status: 200, location: QUICK.location }, { status: 301, location: QUICK.location },
      { status: 302, location: 'http://login.trycloudflare.com/authorize' }, { status: 302, location: 'https://login.trycloudflare.com/authorize/x' },
      { status: 302, location: 'https://login.trycloudflare.com/' }, { status: 302, location: 'https://login.trycloudflare.com:8443/authorize' },
      { status: 302, location: 'https://u:p@login.trycloudflare.com/authorize' }, { status: 302, location: 'https://login.trycloudflare.com.evil.net/authorize' },
      { status: 302, location: 'https://evil.login.trycloudflare.com/authorize' }, { status: 302, location: 'https://brave-ocean.trycloudflare.com/authorize' },
    ]) expect(confirmVerdict(bad, false), JSON.stringify(bad)).toBe('refused');
  });
});

describe('where Share may work at all (here.ts)', () => {
  let root = '';
  beforeAll(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-share-here-')); });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
  const prod = { NODE_ENV: 'production' } as NodeJS.ProcessEnv;
  let ok: { root: string; env: NodeJS.ProcessEnv; packed: boolean; doorTest: () => boolean; dataDir: string };
  let data = '';
  beforeAll(() => {
    data = path.join(root, 'data');
    fs.mkdirSync(data);
    writeAccess(data); // a rented server: no door.json, its Cloudflare Access settings in the data folder
    ok = { root, env: prod, packed: true, doorTest: () => false, dataDir: data };
  });
  it('answers null only for a packed clean CodeWorks in production with no home signs and a clean door', () => {
    expect(notHereWhy(ok)).toBeNull();
  });
  it('needs a positive sign of a clean server\'s door: a good door.json, or with none a good access.json', () => {
    const empty = path.join(root, 'empty');
    fs.mkdirSync(empty, { recursive: true });
    expect(notHereWhy({ ...ok, dataDir: empty })).toMatch(/door settings/);
    fs.writeFileSync(path.join(empty, 'access.json'), '{"team":');
    expect(notHereWhy({ ...ok, dataDir: empty })).toMatch(/door settings/);
    const etc = path.join(root, 'etc/codeworks');
    fs.mkdirSync(etc, { recursive: true });
    try {
      fs.writeFileSync(path.join(etc, 'door.json'), '{"mode":"cloudflare"}');
      expect(notHereWhy(ok)).toBeNull(); // a standalone Cloudflare door: its settings are access.json
      expect(notHereWhy({ ...ok, dataDir: empty })).toMatch(/door settings/);
      fs.writeFileSync(path.join(etc, 'door.json'), '{"mode":"open"}');
      expect(notHereWhy(ok)).toMatch(/door settings/); // a bad door.json never falls back to access.json
      fs.rmSync(path.join(etc, 'door.json'));
      fs.mkdirSync(path.join(etc, 'door.json'));
      expect(notHereWhy(ok)).toMatch(/door settings/);
    } finally { fs.rmSync(etc, { recursive: true, force: true }); }
  });
  it('knows a source checkout from an installed package by server/src beside what runs', () => {
    expect(isSourceCheckout()).toBe(true);
    const pkg = fs.mkdtempSync(path.join(os.tmpdir(), 'cwpkg-'));
    try {
      const self = path.join(pkg, 'server', 'dist', 'features', 'share', 'here.js');
      fs.mkdirSync(path.dirname(self), { recursive: true });
      fs.writeFileSync(self, '');
      expect(isSourceCheckout(self)).toBe(false); // the package: dist only
      fs.mkdirSync(path.join(pkg, 'server', 'src', 'features', 'share'), { recursive: true });
      fs.writeFileSync(path.join(pkg, 'server', 'src', 'features', 'share', 'here.ts'), '');
      expect(isSourceCheckout(self)).toBe(true); // a checkout built in place: dist beside src
    } finally { fs.rmSync(pkg, { recursive: true, force: true }); }
  });
  it('refuses the source folder, the home edition (not packed), a non-production run and a door test copy', () => {
    expect(notHereWhy({ ...ok, packed: false })).toMatch(/installed clean CodeWorks package/);
    expect(notHereWhy({ ...ok, env: { NODE_ENV: 'test' } as NodeJS.ProcessEnv })).toMatch(/NODE_ENV production/);
    expect(notHereWhy({ ...ok, env: {} as NodeJS.ProcessEnv })).toMatch(/NODE_ENV production/);
    expect(notHereWhy({ ...ok, doorTest: () => true })).toMatch(/door test copy/);
    expect(notHereWhy({ root, env: { NODE_ENV: 'production', CODEWORKS_DOOR_TEST: '1' } as NodeJS.ProcessEnv, packed: true })).toMatch(/door test copy/);
    // the repo itself, and the clean source made from it, is never a packed copy (isSourceCheckout)
    expect(notHereWhy({ root, env: prod, doorTest: () => false })).toMatch(/installed clean CodeWorks package/);
  });
  it('refuses a server with the home edition\'s certificate (even a dangling link to it)', () => {
    const dir = path.join(root, 'etc/codeworks/tls');
    fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync('/nonexistent', path.join(dir, 'codeworks.pem'));
    try { expect(notHereWhy(ok)).toMatch(/home edition of CodeWorks' certificate/); } finally { fs.rmSync(path.join(root, 'etc/codeworks'), { recursive: true, force: true }); }
  });
  it('refuses when an Apache site stamps X-CW-Device, or when a site or the folder can\'t be read', () => {
    const sites = path.join(root, 'etc/apache2/sites-enabled');
    fs.mkdirSync(sites, { recursive: true });
    try {
      fs.writeFileSync(path.join(sites, 'plain.conf'), '<VirtualHost *:80>\nServerName example\n</VirtualHost>\n');
      fs.symlinkSync('/nonexistent', path.join(sites, 'gone.conf'));
      expect(notHereWhy(ok)).toBeNull();
      fs.writeFileSync(path.join(sites, 'cw.conf'), 'RequestHeader set x-cw-device "abc"\n');
      expect(notHereWhy(ok)).toMatch(/Apache serves the home edition/);
      fs.rmSync(path.join(sites, 'cw.conf'));
      fs.writeFileSync(path.join(sites, 'locked.conf'), 'x', { mode: 0o000 });
      if (process.getuid?.() !== 0) expect(notHereWhy(ok)).toMatch(/can't read/);
      fs.rmSync(path.join(sites, 'locked.conf'));
      fs.chmodSync(sites, 0o000);
      if (process.getuid?.() !== 0) expect(notHereWhy(ok)).toMatch(/can't read Apache's sites/);
    } finally { fs.chmodSync(sites, 0o755); fs.rmSync(path.join(root, 'etc/apache2'), { recursive: true, force: true }); }
  });
});

describe('the forwarder in front of the dev server', () => {
  it('blocks dot paths, /@fs/, database and key files, and paths it can\'t read plainly', () => {
    for (const p of ['/.env', '/.env.local', '/.git/config', '/a/.git/HEAD', '/.codeworks/x', '/.claude/settings.json', '/%2eenv', '/%2Egit/config', '/a/%2e%2e/b',
      '/@fs/etc/passwd', '/@FS/x', '/%40fs/x', '/files/app.sqlite', '/db.sqlite3', '/x/prod.db', '/x.db-wal', '/id_rsa', '/keys/id_ed25519.pub', '/a%2f.env', '/a\\b', '/%00', '/%zz', 'x',
      '/%252eenv', '/%252e%252e/x', '/a;jsessionid=1', '/.env;x', '/%3b', '/%EF%BC%8Eenv', '/\uff0eenv', '/caf%C3%A9', '/%0d%0a'])
      expect(blockedWhy(p), p).not.toBeNull();
    for (const p of ['/', '/index.html', '/src/main.ts?t=1', '/@vite/client', '/assets/app.js?import', '/database.html', '/about/'])
      expect(blockedWhy(p), p).toBeNull();
  });
  it('reads the port\'s socket from ss the way Preview\'s list writes it, and none without inodes', () => {
    const out = 'LISTEN 0 511 127.0.0.1:5173 0.0.0.0:* uid:1000 ino:4242 sk:1\nLISTEN 0 511 [::1]:5173 [::]:* uid:1000 ino:4343 sk:2\n';
    expect(socketFromSs(out, 5173, 'boot')).toBe('boot:4242');
    expect(socketFromSs('LISTEN 0 511 0.0.0.0:5173 0.0.0.0:* uid:1000 ino:9 sk:1\nLISTEN 0 511 *:5173 *:* ino:8\n', 5173, 'b')).toBe('b:8,9');
    expect(socketFromSs('LISTEN 0 511 127.0.0.1:5173 0.0.0.0:* uid:1000 sk:1\n', 5173, 'b')).toBeNull();
    expect(socketFromSs('LISTEN 0 511 [::1]:5173 [::]:* ino:4\n', 5173, 'b')).toBeNull();
    expect(socketFromSs(out, 5173, '')).toBeNull();
    expect(socketFromSs('', 5173, 'b')).toBeNull();
  });
  it('takes Cloudflare Access\'s token and hop-by-hop headers off, and sends Host as localhost', () => {
    const h = upstreamHeaders({ host: 'x.trycloudflare.com', cookie: 'CF_Authorization=tok; theme=dark; CF_AppSession=s', 'cf-access-jwt-assertion': 'jwt', connection: 'keep-alive', accept: 'text/html' }, 5173);
    expect(h).toEqual({ host: 'localhost:5173', cookie: 'theme=dark', accept: 'text/html' });
    expect(upstreamHeaders({ cookie: 'CF_Authorization=tok' }, 1)).toEqual({ host: 'localhost:1' });
  });

  describe('running', () => {
    let dev: http.Server;
    let devPort = 0;
    const hits: Array<{ url: string; headers: http.IncomingHttpHeaders }> = [];
    const early: string[] = [];
    let socket = 'b:1';
    let changed = 0;
    let fwd: Forwarder;
    const get = (p: string, headers: Record<string, string> = {}) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const r = http.request({ host: '127.0.0.1', port: fwd.port, path: p, headers }, (res) => { let b = ''; res.setEncoding('utf8'); res.on('data', (c: string) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b })); });
      r.on('error', reject); r.end();
    });
    beforeAll(async () => {
      dev = http.createServer((req, res) => { hits.push({ url: req.url ?? '', headers: req.headers }); res.writeHead(200, { 'content-type': 'text/plain', connection: 'close' }); res.end(`dev:${req.url}`); });
      dev.on('upgrade', (req, s: net.Socket, head: Buffer) => {
        hits.push({ url: req.url ?? '', headers: req.headers });
        early.push(head.toString());
        s.on('data', (b) => early.push(b.toString()));
        if (req.url === '/no') { s.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); return; }
        s.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nhello'); setTimeout(() => s.end(), 100);
      });
      await new Promise<void>((r) => dev.listen(0, '127.0.0.1', () => r()));
      devPort = (dev.address() as AddressInfo).port;
      fwd = await startForwarder({ port: devPort, socket: 'b:1', socketNow: async () => socket, onChanged: () => { changed++; } });
    });
    afterAll(async () => { await fwd.close(); dev.closeAllConnections?.(); await new Promise((r) => dev.close(r)); });

    it('listens on loopback only, and passes nothing on until the link is confirmed', async () => {
      const a = await new Promise<string>((resolve) => { const s = net.connect(fwd.port, '127.0.0.1', () => { resolve((s.address() as AddressInfo).address); s.destroy(); }); });
      expect(a).toBe('127.0.0.1');
      fwd.watchFor('cw-share-check-n1');
      expect((await get('/cw-share-check-n1')).status).toBe(503);
      expect(fwd.saw('cw-share-check-n1')).toBe(true);
      expect(fwd.saw('cw-share-check-other')).toBe(false);
      expect(hits).toEqual([]);
    });
    it('once open: blocks the secret paths on every request without passing them on, and forwards the rest', async () => {
      fwd.open();
      for (const p of ['/.env', '/.git/config', '/@fs/etc/passwd', '/app.sqlite', '/%2eenv']) expect((await get(p)).status, p).toBe(404);
      expect(hits).toEqual([]);
      const r = await get('/src/main.ts?x=1', { cookie: 'CF_Authorization=tok; a=1', 'cf-access-jwt-assertion': 'jwt', host: 'brave.trycloudflare.com' });
      expect(r).toEqual({ status: 200, body: 'dev:/src/main.ts?x=1' });
      expect(hits[0].headers.host).toBe(`localhost:${devPort}`);
      expect(hits[0].headers.cookie).toBe('a=1');
      expect(hits[0].headers['cf-access-jwt-assertion']).toBeUndefined();
    });
    it('passes a websocket upgrade on, and blocks one to a secret path', async () => {
      const up = (p: string) => new Promise<string>((resolve) => {
        // the visitor sends bytes right after its request, before any answer: they must wait for the dev server's 101
        const s = net.connect(fwd.port, '127.0.0.1', () => s.write(`GET ${p} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nEARLY`));
        let b = ''; s.on('data', (c) => { b += c.toString(); }); s.on('close', () => resolve(b)); s.on('error', () => resolve(b));
      });
      early.length = 0;
      expect(await up('/no')).toMatch(/^HTTP\/1\.1 502/);
      expect(early.join('')).toBe(''); // a dev server that didn't say 101 never got the visitor's bytes
      expect(await up('/hmr')).toMatch(/^HTTP\/1\.1 101[\s\S]*hello$/);
      expect(early.join('')).toBe('EARLY'); // after the 101, they go on
      expect(await up('/.git/x')).toMatch(/^HTTP\/1\.1 404/);
    });
    it('the moment the dev server\'s socket changes, nothing is passed on and the link is told to end', async () => {
      await wait(600); // past the socket cache
      socket = 'b:2';
      const before = hits.length;
      expect((await get('/index.html')).status).toBe(503);
      expect(changed).toBe(1);
      expect(hits.length).toBe(before);
      socket = 'b:1';
      expect((await get('/index.html')).status).toBe(503); // ended for good
      expect(changed).toBe(1);
    });
  });
});

describe('the forwarder and a page that streams', () => {
  it('a visitor who leaves, and the link ending, close the request to the dev server', async () => {
    const open = new Set<http.IncomingMessage>();
    let closed = 0;
    // A dev server that streams forever (server-sent events): it answers the head, then never ends.
    const dev = http.createServer((req, res) => {
      open.add(req);
      res.on('close', () => { open.delete(req); closed++; });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: hi\n\n');
    });
    await new Promise<void>((r) => dev.listen(0, '127.0.0.1', () => r()));
    const devPort = (dev.address() as AddressInfo).port;
    const fwd = await startForwarder({ port: devPort, socket: 'b:1', socketNow: async () => 'b:1', onChanged: () => undefined });
    fwd.open();
    const visit = () => new Promise<http.ClientRequest>((resolve, reject) => {
      const r = http.request({ host: '127.0.0.1', port: fwd.port, path: '/events' }, (res) => { res.once('data', () => resolve(r)); });
      r.on('error', () => undefined); r.on('timeout', () => reject(new Error('no answer'))); r.end();
    });
    try {
      const a = await visit();
      expect(open.size).toBe(1);
      a.destroy(); // the visitor closes the tab
      await until(() => closed === 1, 3000);
      expect(open.size).toBe(0);
      await visit();
      expect(open.size).toBe(1);
      await fwd.close(); // the link ends while the stream is still open
      await until(() => closed === 2, 3000);
    } finally {
      await fwd.close().catch(() => undefined);
      dev.closeAllConnections?.(); await new Promise((r) => dev.close(r));
    }
  });
});

interface FakeFwd extends Forwarder { opened: boolean; seen: Set<string>; closed: number }
/** Stand-ins: a dev server whose answers are a map, a cloudflared that prints `link` (or nothing), an outside answer. */
function fakes(over: Partial<ShareDeps> & {
  link?: string | null; outside?: (path: string, f: FakeFwd) => LinkAnswer | null; socket?: () => string | undefined; socketNow?: () => string | null;
} = {}) {
  const started: Array<{ stop: number; spec: unknown }> = [];
  const fwds: FakeFwd[] = [];
  let exit: ((c: number | null) => void) | null = null;
  const sock = () => (over.socket ? over.socket() : 'b:1');
  const deps: ShareDeps = {
    now: () => Date.now(),
    notHere: () => null,
    portOf: async () => { const s = sock(); return { ok: true, what: 'Vite dev server', ...(s ? { socket: s } : {}) }; },
    socketNow: async () => (over.socketNow ? over.socketNow() : sock() ?? null),
    ask: async (_p, pth) => (pth === '/' ? { status: 200, contentType: 'text/html', body: '<html></html>' } : { status: 404, contentType: 'text/plain', body: 'no' }),
    askLink: async (_u, p) => (over.outside ? over.outside(p, fwds[fwds.length - 1]) : ACCESS),
    cloudflared: () => '/usr/bin/cloudflared',
    help: async () => ({ allowedMail: true, metrics: true }),
    forwarder: async () => {
      const f: FakeFwd = { port: 40000 + fwds.length, opened: false, seen: new Set(), closed: 0, open() { f.opened = true; }, saw: (n) => f.seen.has(n), watchFor: () => undefined, close: async () => { f.closed++; } };
      fwds.push(f);
      return f;
    },
    start: (spec, onLine, onExit) => {
      const rec = { stop: 0, spec };
      started.push(rec);
      exit = onExit;
      const link = over.link === undefined ? 'https://brave-ocean.trycloudflare.com' : over.link;
      setTimeout(() => { onLine('INF Requesting new quick Tunnel on trycloudflare.com...'); if (link) onLine(`INF |  ${link}  |`); }, 5);
      return { pid: undefined, stop: async () => { rec.stop++; } };
    },
    linkWaitMs: 300, confirmWaitMs: 200, confirmEveryMs: 20, watchEveryMs: 30,
    ...over,
  };
  return { deps, started, fwds, exit: (c: number | null) => exit?.(c) };
}

describe('the manager: making, watching and ending a link', () => {
  let t: TestCtx;
  const P = '/srv/projects/demo';
  const input = { project: P, port: 5173, email: 'friend@example.com', minutes: 15 };
  beforeAll(() => { t = makeCtx([]); migrate(t.ctx.db); });
  afterAll(async () => { await t.cleanup(); });
  afterEach(() => { t.ctx.db.exec('DELETE FROM f_share__links'); });

  const refusal = async (m: ShareManager, status: number, words: RegExp) => {
    const e = await m.create(input).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ShareRefusal);
    expect((e as ShareRefusal).status).toBe(status);
    expect((e as Error).message).toMatch(words);
    expect(ofProject(t.ctx, P)).toEqual([]); // the reservation was taken back
  };

  it('refuses where Share can\'t work, a port that isn\'t the project\'s own, a port with no socket to name, without cloudflared or --allowed-mail, and when nothing answers', async () => {
    await refusal(new ShareManager(t.ctx, fakes({ notHere: () => 'Share never works in a door test copy.' }).deps), 404, /door test copy/);
    await refusal(new ShareManager(t.ctx, fakes({ portOf: async () => ({ ok: false, why: 'Port 5173 is an Apache site' }) }).deps), 400, /Apache/);
    await refusal(new ShareManager(t.ctx, fakes({ socket: () => undefined }).deps), 409, /can't name the listening socket/);
    await refusal(new ShareManager(t.ctx, fakes({ socketNow: () => null }).deps), 409, /can't name the listening socket/);
    await refusal(new ShareManager(t.ctx, fakes({ socketNow: () => 'b:9' }).deps), 409, /changed while CodeWorks looked/);
    await refusal(new ShareManager(t.ctx, fakes({ cloudflared: () => null }).deps), 409, /cloudflared isn't installed/);
    await refusal(new ShareManager(t.ctx, fakes({ help: async () => ({ allowedMail: false, metrics: true }) }).deps), 409, /allowed-mail/);
    await refusal(new ShareManager(t.ctx, fakes({ help: async () => ({ allowedMail: false, metrics: false, failed: true }) }).deps), 409, /couldn't ask this server's cloudflared[\s\S]*Try again/);
    await refusal(new ShareManager(t.ctx, fakes({ ask: async () => null }).deps), 409, /Nothing answered/);
  });
  it('refuses a dev server that hands out .env, saying what and why', async () => {
    const f = fakes({ ask: async (_p, pth) => (pth === '/.env' ? { status: 200, contentType: 'text/plain', body: 'SECRET_KEY=abc\n' } : { status: 200, contentType: 'text/html', body: '<html></html>' }) });
    await refusal(new ShareManager(t.ctx, f.deps), 409, /hands out \/\.env/);
    expect(f.started).toHaveLength(0);
  });
  it('the limits hold for presses at the same moment: the row is reserved before anything is awaited', async () => {
    const m = new ShareManager(t.ctx, fakes().deps);
    const all = await Promise.allSettled([1, 2, 3, 4, 5].map((i) => m.create({ ...input, email: `p${i}@example.com` })));
    expect(all.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    expect(all.filter((r) => r.status === 'rejected').map((r) => String((r as PromiseRejectedResult).reason.message))).toEqual(['3 links are live already. Stop one first.', '3 links are live already. Stop one first.']);
    const same = await Promise.allSettled([m.create({ ...input, email: 'q@example.com' })]);
    expect(same[0].status).toBe('rejected');
    await m.stopAll();
  });
  it('cloudflared is pointed at the forwarder, never the dev server; the forwarder opens only after the outside check, which asks a fresh nonce path', async () => {
    const asked: string[] = [];
    const f = fakes({ outside: (p) => { asked.push(p); return ACCESS; } });
    const m = new ShareManager(t.ctx, f.deps);
    const row = await m.create(input);
    expect(row.state).toBe('starting');
    expect(f.started[0].spec).toEqual({ bin: '/usr/bin/cloudflared', forwardPort: f.fwds[0].port, email: 'friend@example.com', minutes: 15, metrics: true });
    expect(f.fwds[0].opened).toBe(false);
    await until(() => get(t.ctx, row.id)?.state === 'live');
    expect(f.fwds[0].opened).toBe(true);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/^\/cw-share-check-[0-9a-f]{32}$/);
    const live = get(t.ctx, row.id)!;
    expect(live.url).toBe('https://brave-ocean.trycloudflare.com');
    expect(live.endsAt).toBeGreaterThanOrEqual(row.endsAt);
    expect(m.stop(row.id)).toBe(true);
    expect(get(t.ctx, row.id)).toMatchObject({ state: 'ended', url: '', endReason: 'stopped' });
    expect(f.started[0].stop).toBe(1);
    expect(f.fwds[0].closed).toBe(1);
    expect(m.stop(row.id)).toBe(false);
  });
  it('the outside check asks with an ordinary browser\'s user agent', () => {
    expect(BROWSER_UA).toMatch(/^Mozilla\/5\.0 .*Chrome\//);
  });
  it('ends a link at once when the nonce reached the forwarder, the site answered, or any other answer came; and when no answer comes in time', async () => {
    const cases: Array<[NonNullable<Parameters<typeof fakes>[0]>['outside'], string]> = [
      [(p, fw) => { fw.seen.add(p.slice(1)); return ACCESS; }, 'open'],
      [() => ({ status: 200, location: null }), 'open'],
      [() => ({ status: 302, location: '/login' }), 'unconfirmed'],
      [() => ({ status: 403, location: null }), 'unconfirmed'],
      [() => null, 'unconfirmed'],
    ];
    for (const [outside, reason] of cases) {
      const f = fakes({ outside });
      const r = await new ShareManager(t.ctx, f.deps).create(input);
      await until(() => get(t.ctx, r.id)?.state === 'ended');
      expect(get(t.ctx, r.id)!.endReason).toBe(reason);
      expect(f.fwds[0].opened).toBe(false);
      expect(f.fwds[0].closed).toBe(1);
    }
  });
  it('fails when cloudflared gives no link in time, or stops first; ends when cloudflared stops later', async () => {
    const a = new ShareManager(t.ctx, fakes({ link: null }).deps);
    const r1 = await a.create(input);
    await until(() => get(t.ctx, r1.id)?.state === 'ended');
    expect(get(t.ctx, r1.id)).toMatchObject({ endReason: 'failed', note: 'cloudflared gave no link in time.' });
    const f = fakes();
    const b = new ShareManager(t.ctx, f.deps);
    const r2 = await b.create(input);
    await until(() => get(t.ctx, r2.id)?.state === 'live');
    f.exit(0);
    expect(get(t.ctx, r2.id)!.endReason).toBe('exited');
  });
  it('ends a live link when another program takes the port, and when its time is up', async () => {
    let sock = 'b:1';
    const m = new ShareManager(t.ctx, fakes({ socket: () => sock }).deps);
    const r = await m.create(input);
    await until(() => get(t.ctx, r.id)?.state === 'live');
    sock = 'b:2';
    await until(() => get(t.ctx, r.id)?.state === 'ended');
    expect(get(t.ctx, r.id)!.endReason).toBe('changed');
    const short = new ShareManager(t.ctx, fakes().deps);
    const r2 = await short.create({ ...input, minutes: 0.002 }); // the manager is given minutes as checked by the route; 0.12 s here
    await until(() => get(t.ctx, r2.id)?.state === 'ended');
    expect(get(t.ctx, r2.id)!.endReason).toBe('expired');
  });
  it('one per project, port and person; stopping all ends them as a restart and refuses new ones', async () => {
    const m = new ShareManager(t.ctx, fakes().deps);
    await m.create(input);
    await expect(m.create(input)).rejects.toThrow(/live link/);
    await m.stopAll();
    expect(open(t.ctx)).toEqual([]);
    expect(ofProject(t.ctx, P).every((r) => r.endReason === 'restart')).toBe(true);
    await expect(m.create({ ...input, email: 'z@example.com' })).rejects.toThrow(/stopping/);
  });
  it('a link stopped, or Share turned off, while its forwarder is still starting never starts cloudflared, and its forwarder is closed', async () => {
    for (const how of ['stop', 'stopAll'] as const) {
      let ready: () => void = () => undefined;
      const held = new Promise<void>((r) => { ready = r; });
      const f = fakes();
      const plain = f.deps.forwarder;
      let asked = false;
      const m = new ShareManager(t.ctx, { ...f.deps, forwarder: async (o) => { asked = true; await held; return plain(o); } });
      const made = m.create(input).catch((x: unknown) => x);
      await until(() => asked);
      const row = open(t.ctx)[0];
      if (how === 'stop') expect(m.stop(row.id)).toBe(true); else await m.stopAll();
      ready();
      const e = await made;
      expect(e, how).toBeInstanceOf(ShareRefusal);
      expect((e as Error).message).toMatch(/stopped before it was made|stopping/);
      expect(f.started, how).toHaveLength(0); // cloudflared never ran
      expect(f.fwds[0].closed, how).toBe(1);
      expect(m.liveCount()).toBe(0);
      expect(open(t.ctx)).toEqual([]);
      t.ctx.db.exec('DELETE FROM f_share__links');
    }
  });
  it('at start, rows left open by the last CodeWorks are ended; the store exports without the address and erases a project', async () => {
    insert(t.ctx, { id: 'aaaaaaaaaaaa', project: P, port: 5173, what: 'x', email: 'a@example.com', minutes: 60, created: 1, endsAt: 2, state: 'live', url: 'https://x.trycloudflare.com', endedAt: null, endReason: null, note: '' });
    new ShareManager(t.ctx, fakes().deps).begin();
    expect(get(t.ctx, 'aaaaaaaaaaaa')).toMatchObject({ state: 'ended', endReason: 'restart', url: '' });
    const s = stores[0];
    if (!s.perProject) throw new Error('per project');
    const files = await s.exportProject(t.ctx, P);
    expect(files[0].path).toBe('links.json');
    expect(String(files[0].data)).not.toContain('url');
    await s.eraseProject(t.ctx, P);
    expect(ofProject(t.ctx, P)).toEqual([]);
  });
});

describe('cloudflared in its sandbox (a stand-in script; the real one never runs)', () => {
  let dir = '';
  const hasBwrap = !!findBwrap();
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-share-'));
    fs.writeFileSync(path.join(dir, 'cloudflared'), [
      '#!/usr/bin/bash',
      'if [ "$2" = "--help" ]; then echo "   --allowed-mail value  who may open it"; echo "   --metrics value  where"; exit 0; fi',
      'echo "INF |  https://quiet-river.trycloudflare.com  |" >&2',
      'echo "ARGS $*"',
      'echo "HOME $HOME"',
      'ls /etc | tr "\\n" " "; echo',
      'sleep 30',
    ].join('\n'), { mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'old'), '#!/usr/bin/bash\necho "   --url value"\n', { mode: 0o755 });
  });
  afterAll(() => { setCloudflaredForTests(null); fs.rmSync(dir, { recursive: true, force: true }); });

  it('the stand-in switch is for tests only', () => {
    const was = process.env.VITEST;
    delete process.env.VITEST;
    try { expect(() => setCloudflaredForTests('/x')).toThrow(/tests only/); } finally { process.env.VITEST = was; }
  });
  it('builds the sandbox with no CodeWorks folders, no /etc/cloudflared, an empty environment, a loopback metrics port and a hard time limit', () => {
    const argv = tunnelArgv('/usr/bin/cloudflared', 41000, 'friend@example.com', 15, true);
    expect(argv).toEqual(['/usr/bin/timeout', '-k', '10', '1080', '/usr/bin/cloudflared', 'tunnel', '--no-autoupdate', '--metrics', '127.0.0.1:0', '--url', 'http://127.0.0.1:41000', '--allowed-mail=friend@example.com']);
    expect(tunnelArgv('/usr/bin/cloudflared', 41000, 'a@example.com', 60)).not.toContain('--metrics');
    const a = sandboxArgs('/usr/bin/cloudflared', argv, true);
    expect(a).toEqual(expect.arrayContaining(['--unshare-all', '--share-net', '--die-with-parent', '--new-session', '--clearenv']));
    expect(a.join(' ')).not.toMatch(/\/etc\/cloudflared|\.codeworks|\/home\/[a-z]+\/|--bind /);
    expect(sandboxArgs('/usr/bin/cloudflared', ['x'], false)).not.toContain('--share-net');
  });
  it.skipIf(!hasBwrap)('reads --allowed-mail and --metrics from the program\'s own help', async () => {
    expect(await supportsAllowedMail(path.join(dir, 'cloudflared'))).toBe(true);
    expect(await cloudflaredHelp(path.join(dir, 'cloudflared'))).toEqual({ allowedMail: true, metrics: true });
    expect(await cloudflaredHelp(path.join(dir, 'old'))).toEqual({ allowedMail: false, metrics: false });
  });
  it.skipIf(!hasBwrap)('a help run that fails says so and is never kept: the next press asks the program again', async () => {
    // The same name, size and time both times (the cache's key): only a run that ended cleanly may be remembered.
    const bin = path.join(dir, 'flaky');
    const put = (text: string) => { fs.writeFileSync(bin, text, { mode: 0o755 }); fs.utimesSync(bin, 1_700_000_000, 1_700_000_000); };
    put('#!/usr/bin/bash\necho "   --xxxxxxx-mail value"; exit 3\n');
    expect(await cloudflaredHelp(bin)).toEqual({ allowedMail: false, metrics: false, failed: true });
    put('#!/usr/bin/bash\necho "   --allowed-mail value"; exit 0\n');
    expect(await cloudflaredHelp(bin)).toEqual({ allowedMail: true, metrics: false });
  });
  it.skipIf(!hasBwrap)('a help run that ends non-zero but printed --allowed-mail is taken as the program\'s answer', async () => {
    const bin = path.join(dir, 'nonzero');
    fs.writeFileSync(bin, '#!/usr/bin/bash\necho "   --allowed-mail value"; echo "   --metrics value"; exit 1\n', { mode: 0o755 });
    expect(await cloudflaredHelp(bin)).toEqual({ allowedMail: true, metrics: true });
  });
  it.skipIf(!hasBwrap)('runs it sandboxed, reads its link, and a stop ends the whole group', async () => {
    const lines: string[] = [];
    let ended = false;
    const tun = startTunnel({ bin: path.join(dir, 'cloudflared'), forwardPort: 41000, email: 'friend@example.com', minutes: 15 }, (l) => lines.push(l), () => { ended = true; });
    await until(() => lines.length >= 4, 5000);
    expect(lines.map(linkIn).find(Boolean)).toBe('https://quiet-river.trycloudflare.com');
    expect(lines).toContain('ARGS tunnel --no-autoupdate --url http://127.0.0.1:41000 --allowed-mail=friend@example.com');
    expect(lines).toContain('HOME /home/share');
    expect(lines[3]).not.toMatch(/cloudflared|passwd|shadow/); // /etc holds only what name lookups and certificates need
    await tun.stop();
    expect(ended).toBe(true);
    expect(() => process.kill(tun.pid!, 0)).toThrow();
  });
});

describe('the routes', () => {
  let t: TestCtx;
  let root = '';
  let project = '';
  let app: FastifyInstance;
  let restore: (() => void) | null = null;
  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-share-root-'));
    project = path.join(root, 'demo');
    fs.mkdirSync(project);
    project = fs.realpathSync(project);
    t = makeCtx([root]);
    restore = setEditionForTests('home');
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /share/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
  });
  afterAll(async () => { setViaApacheForTests(null); await stopFeatures(); restore?.(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });

  it('is declared as the contract asks: Server group, off by default in both editions', () => {
    expect(feature).toMatchObject({ id: 'share', group: 'serv', edition: 'both', defaultOn: { home: false, clean: false }, idea: 23 });
    expect(featureOn('share')).toBe(false);
  });
  it('answers the off marker while off', async () => {
    const r = await app.inject({ method: 'GET', url: `/api/share?project=${encodeURIComponent(project)}`, headers: browserHeaders(t) });
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('share');
  });
  it('turned on at home, it says it is not available here and never makes a link', async () => {
    expect((await setFeature(app, t, 'share', true)).statusCode).toBe(200);
    const g = await app.inject({ method: 'GET', url: `/api/share?project=${encodeURIComponent(project)}`, headers: browserHeaders(t) });
    expect(g.json()).toMatchObject({ available: false, ports: [], shares: [] });
    const p = await app.inject({ method: 'POST', url: '/api/share', payload: { project, port: 5173, email: 'friend@example.com' }, headers: browserHeaders(t) });
    expect(p.statusCode).toBe(404);
    expect(p.headers['x-codeworks-feature-off']).toBeUndefined();
    await setFeature(app, t, 'share', false);
  });
  it('the clean edition run from the source folder (a test copy) is not a place Share works either', async () => {
    const { realRouteDeps } = await import('../../src/features/share/routes.js');
    const { realDeps } = await import('../../src/features/share/manager.js');
    expect(realRouteDeps.notHere()).toMatch(/only on a clean CodeWorks server/);
    expect(realDeps.notHere()).toMatch(/only on a clean CodeWorks server/);
    const back = setEditionForTests('clean');
    try {
      expect(realRouteDeps.notHere()).toMatch(/installed clean CodeWorks package/);
      expect(realDeps.notHere()).toMatch(/installed clean CodeWorks package/);
    } finally { back(); }
  });

  it('where Share works: person-only to make, every value checked, and Stop needs only the login', async () => {
    let person: string | null = 'The call came from a Claude session.';
    const made: unknown[] = [];
    const sub = await buildApp(t.ctx, [shareRoutes({ notHere: () => null, person: async () => person, ports: async () => [{ port: 5173, title: '5173 · demo · Vite dev server' }] })]);
    const m = new ShareManager(t.ctx, fakes().deps);
    const orig = m.create.bind(m);
    m.create = async (i) => { made.push(i); return orig(i); };
    setManager(m);
    try {
      const post = (payload: object) => sub.inject({ method: 'POST', url: '/api/share', payload, headers: browserHeaders(t) });
      const good = { project, port: 5173, email: 'friend@example.com', minutes: 60 };
      expect((await sub.inject({ method: 'POST', url: '/api/share', payload: good })).statusCode).toBe(401);
      const r = await post(good);
      expect(r.statusCode).toBe(403);
      expect(r.json().error).toMatch(/Only you can share a project/);
      person = null;
      expect((await post({ ...good, project: '/etc' })).statusCode).toBe(400);
      expect((await post({ ...good, port: '5173' })).statusCode).toBe(400);
      expect((await post({ ...good, email: 'a@b' })).statusCode).toBe(400);
      expect((await post({ ...good, minutes: 600 })).statusCode).toBe(400);
      expect(made).toHaveLength(0);
      const ok = await post(good);
      expect(ok.statusCode).toBe(200);
      const id = ok.json().share.id as string;
      const g = await sub.inject({ method: 'GET', url: `/api/share?project=${encodeURIComponent(project)}`, headers: browserHeaders(t) });
      expect(g.headers['cache-control']).toBe('no-store');
      expect(g.json()).toMatchObject({ available: true, ports: [{ port: 5173 }], shares: [{ id, email: 'friend@example.com' }] });
      expect((await sub.inject({ method: 'POST', url: '/api/share/stop', payload: { id: 'nope' }, headers: browserHeaders(t) })).statusCode).toBe(400);
      expect((await sub.inject({ method: 'POST', url: '/api/share/stop', payload: { id }, headers: browserHeaders(t) })).statusCode).toBe(200);
      expect((await sub.inject({ method: 'POST', url: '/api/share/stop', payload: { id }, headers: browserHeaders(t) })).statusCode).toBe(404);
    } finally { await m.stopAll(); setManager(null); await sub.close(); }
  });
});

describe('the installer step (run against a temporary folder, never as root)', () => {
  const stepFile = path.join(__dirname, '../../../deploy/install/steps/145-share.sh');
  const run = (withCloudflared: boolean, homeWhy = '') => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-share-step-'));
    try {
      const bin = path.join(dir, 'bin');
      fs.mkdirSync(bin);
      fs.mkdirSync(path.join(dir, 'sources'));
      if (withCloudflared) fs.writeFileSync(path.join(bin, 'cloudflared'), '#!/usr/bin/bash\n', { mode: 0o755 });
      const body = fs.readFileSync(stepFile, 'utf8').replaceAll('/etc/apt/sources.list.d', path.join(dir, 'sources'));
      const stubs = [
        `log() { echo "$*" >> "${dir}/log"; }`, 'fail() { log fail "$*"; exit 3; }', 'begin() { log begin "$@"; }',
        `cw_refuse_home() { log cw_refuse_home; [ -z "${homeWhy}" ] || fail "${homeWhy}"; }`,
        'add_key() { log add_key "$@"; }', 'apt_update() { log apt_update; }', 'apt_get() { log apt_get "$@"; }', '',
      ].join('\n');
      const r = spawnSync('/usr/bin/bash', ['-c', `set -euo pipefail\n${stubs}${body}`], { encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin` } });
      const log = fs.existsSync(path.join(dir, 'log')) ? fs.readFileSync(path.join(dir, 'log'), 'utf8') : '';
      return { status: r.status, out: r.stdout, log, sources: fs.readdirSync(path.join(dir, 'sources')) };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  it('refuses a home edition server first, installs cloudflared from Cloudflare\'s source when it is missing, and changes nothing when it is there', () => {
    const home = run(false, 'home edition');
    expect(home.status).toBe(3);
    expect(home.log).toBe('begin share\ncw_refuse_home\nfail home edition\n');
    expect(home.sources).toEqual([]);
    const fresh = run(false);
    expect(fresh.status).toBe(0);
    expect(fresh.log).toBe('begin share\ncw_refuse_home\nadd_key https://pkg.cloudflare.com/cloudflare-main.gpg /usr/share/keyrings/cloudflare-main.gpg\napt_update\napt_get install cloudflared\n');
    expect(fresh.sources).toEqual(['cloudflared.list']);
    const again = run(true);
    expect(again.status).toBe(0);
    expect(again.log).toBe('begin share\ncw_refuse_home\n');
    expect(again.out).toMatch(/in place already/);
    expect(fs.readFileSync(stepFile, 'utf8')).not.toMatch(/ufw|systemctl|tunnel (run|login|create)|--url/);
  });
});
