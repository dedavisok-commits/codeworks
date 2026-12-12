import { describe, it, expect, afterAll } from 'vitest';
import { removeOwnDataDir } from './ownDataDir.js'; // first: its own data folder (see there)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright-core';
import type { WebSocket } from 'ws';
import { BrowserHub } from '../src/services/browser.js';
import { SCREEN, displayAuth, ensureDisplay, stopDisplay } from '../src/services/xvfb.js';
import { Wheel } from '../src/services/wheel.js';

/**
 * Take the wheel for real: Xvfb, a plain Chrome and x11vnc on a THROWAWAY profile (never ~/.codeworks/browser-profile), against a
 * fixture web server. Opt-in (it starts Chrome and a screen): CODEWORKS_LIVE_WHEEL=1 npx vitest run test/wheelLive.test.ts
 *
 * The round trip: the helper's Chrome gets a login cookie from the fixture; the plain Chrome (no remote control) must send it
 * (the profile carries over), moves on to /done by itself (standing in for the owner doing the check) and gets a second cookie there;
 * at the hand back the helper's Chrome opens /done again and sends both cookies. And x11vnc listens on no network address.
 * The plain Chrome's window fills the screen exactly with its page laid out 1920 wide at scale 2, and a popup opened by a click
 * sent through the screen sharing lands inside the screen too (2026-11-11: the window was twice the screen's size).
 */

const live = process.env.CODEWORKS_LIVE_WHEEL === '1'
  && fs.existsSync('/usr/bin/Xvfb') && fs.existsSync('/usr/bin/x11vnc') && (() => { try { return fs.existsSync(chromium.executablePath()); } catch { return false; } })();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => unknown, what: string, ms = 20_000) {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`${what}: not within ${ms} ms`); await sleep(100); }
}
const pgrep = (pattern: string) => { try { return execFileSync('pgrep', ['-u', String(process.getuid?.()), '-f', '--', pattern], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').map(Number).filter((n) => n > 1 && n !== process.pid); } catch { return []; } };
const cmdline = (pid: number) => fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
/** The plain Chrome's top-level windows on the screen (xwininfo): [width, height, x, y] in real pixels. */
function chromeWindows(display: string, auth: string, profile: string): number[][] {
  const out = execFileSync('xwininfo', ['-root', '-children'], { encoding: 'utf8', env: { ...process.env, DISPLAY: display, XAUTHORITY: auth } });
  return out.split('\n').filter((l) => l.includes(profile)).map((l) => /\s(\d+)x(\d+)\+(-?\d+)\+(-?\d+)\s/.exec(l)).filter((m): m is RegExpExecArray => !!m).map((m) => m.slice(1, 5).map(Number));
}
const ss = (flags: string) => execFileSync('ss', [flags, '-p'], { encoding: 'utf8' }).split('\n').filter((l) => /x11vnc/.test(l));

class FakeWs extends EventEmitter {
  readyState = 1; bufferedAmount = 0; sent: Buffer[] = [];
  send(d: Buffer, _o?: unknown, cb?: () => void) { this.sent.push(Buffer.from(d)); cb?.(); }
  close() { this.readyState = 3; this.emit('close'); }
  terminate() { this.close(); }
}

const REPORT = "'?iw='+innerWidth+'&ih='+innerHeight+'&ow='+outerWidth+'&oh='+outerHeight+'&x='+screenX+'&y='+screenY+'&sw='+screen.width+'&sh='+screen.height+'&dpr='+devicePixelRatio";
const CHECK_PAGE = '<!doctype html><title>Check</title><style>html,body{margin:0;height:100%}button{width:100%;height:100%;font-size:40px}</style>'
  + '<button id="b">Verify</button><script>'
  + `fetch('/size'+${REPORT});`
  + "document.getElementById('b').onclick=function(){var w=window.open('/pop','pop','popup,width=600,height=500');"
  + "var t=setInterval(function(){if(!w||w.closed){clearInterval(t);location.href='/done';}},200);};</script>";
const POP_PAGE = `<!doctype html><title>Popup</title>popup<script>fetch('/popsize'+${REPORT}).then(function(){window.close();});</script>`;

describe.skipIf(!live)('the wheel with a real Chrome, screen and x11vnc', () => {
  let server: http.Server;
  let scratch = '';
  afterAll(async () => {
    await new Promise((r) => server?.close(r));
    stopDisplay();
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
    removeOwnDataDir();
  });

  it('takes, shows the screen over the unix socket only, carries the profile both ways, and hands back with nothing left running', async () => {
    const requests: Array<{ path: string; cookie: string; ua: string; q: Record<string, number> }> = [];
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      const cookie = String(req.headers.cookie ?? '');
      requests.push({ path: url.pathname, cookie, ua: String(req.headers['user-agent'] ?? ''), q: Object.fromEntries([...url.searchParams].map(([k, v]) => [k, Number(v)])) });
      if (url.pathname === '/set') {
        const head: Record<string, string | string[]> = { 'content-type': 'text/html' };
        // First visit (the helper's Chrome): sets the login cookie. Later (the plain Chrome, cookie carried): the check. It reports
        // its window's size; a click anywhere (sent through the screen sharing) opens a popup, which reports where it landed and
        // closes; then it moves on by itself, as a person would.
        if (!/(^|; )a=1/.test(cookie)) head['set-cookie'] = 'a=1; Max-Age=3600; Path=/';
        res.writeHead(200, head).end(/(^|; )a=1/.test(cookie) ? CHECK_PAGE : '<!doctype html><title>Login</title>helper');
        return;
      }
      if (url.pathname === '/size' || url.pathname === '/popsize') { res.writeHead(204).end(); return; }
      if (url.pathname === '/pop') { res.writeHead(200, { 'content-type': 'text/html' }).end(POP_PAGE); return; }
      if (url.pathname === '/done') { res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'b=1; Max-Age=3600; Path=/' }).end('<!doctype html><title>Done</title>done'); return; }
      res.writeHead(404).end('no');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cwwheellive-'));
    const profile = path.join(scratch, 'profile');
    const key = 's1:console-k1';
    const hub = new BrowserHub(profile);
    const wheel = new Wheel({ host: hub, baseDir: path.join(scratch, 'wheel') });
    const downloadDir = path.join(scratch, 'dl');
    // This test's x11vnc only: a running CodeWorks may hold the wheel for a real job meanwhile (its own x11vnc, never touched).
    const ours = (argv: string[]) => argv.some((a) => a.startsWith(path.join(scratch, 'wheel') + '/') && a.endsWith('vnc.sock'));
    try {
      // The helper's Chrome logs in at /set.
      await hub.openConsoleTab(key, base + '/set', { downloadDir });
      expect((await hub.look(key)).title).toBe('Login');
      expect(pgrep(`--user-data-dir=${profile}`).length).toBeGreaterThan(0);

      await wheel.take({ jobId: 'k1', project: '/p', key, jobUrl: base + '/set', running: () => true, reopen: (u) => hub.openConsoleTab(key, u, { downloadDir }) });
      expect(wheel.holds('/p', 'k1')).toBe(true);
expect(wheel.holds('/other', 'k1')).toBe(false);
      expect(hub.wheelHeld()).toBe(true);
      await expect(hub.look(key)).rejects.toThrow(); // the helper's tab is gone with its Chrome

      // The plain Chrome: no remote control of any kind, no disguise.
      const chromePids = pgrep(`--user-data-dir=${profile}`);
      expect(chromePids.length).toBeGreaterThan(0);
      const main = chromePids.map(cmdline).find((c) => !c.some((a) => a.startsWith('--type=')))!;
      expect(main).toBeDefined();
      const all = main.join(' ');
      expect(all).not.toMatch(/remote-debugging|enable-automation|AutomationControlled|headless|disable-blink|user-agent/i);
      expect(main).toContain('--password-store=basic');
      expect(main).toEqual(expect.arrayContaining(['--disable-extensions', '--disable-features=MediaRouter,DialMediaRouteProvider', '--window-size=1920,1080', '--force-device-scale-factor=2']));
      expect(main.at(-2)).toBe('--');
      expect(main.some((a) => a.startsWith('--proxy-server=http://127.0.0.1:'))).toBe(true);

      // x11vnc: unix socket only. No TCP or UDP listener of x11vnc at all.
      const vncPids = pgrep('x11vnc').filter((p) => ours(cmdline(p)));
      expect(vncPids).toHaveLength(1);
      const vncArgs = cmdline(vncPids[0]);
      console.log('x11vnc command line:', vncArgs.join(' '));
      expect(vncArgs[vncArgs.indexOf('-rfbport') + 1]).toBe('0');
      expect(ss('-lnt')).toEqual([]);
      expect(ss('-lnu')).toEqual([]);
      expect(ss('-lx').filter((l) => l.includes(scratch) && /vnc\.sock/.test(l))).toHaveLength(1);

      // The one way in answers like a VNC server.
      const ws = new FakeWs();
      expect(wheel.attach(ws as unknown as WebSocket, '/p', 'k1')).toBe(true);
      // The whole handshake through the bridge, as noVNC does it: version, security type None, ClientInit, ServerInit, then one
      // framebuffer update with pixels. -localhost must not refuse a unix-socket client, and a picture must really come through.
      let at = 0;
      const got = () => Buffer.concat(ws.sent);
      const read = async (n: number) => { await until(() => got().length - at >= n, `${n} bytes from the screen`); const b = Buffer.from(got().subarray(at, at + n)); at += n; return b; };
      const send = (b: Buffer) => ws.emit('message', b, true);
      expect((await read(12)).toString()).toBe('RFB 003.008\n');
      send(Buffer.from('RFB 003.008\n'));
      const nTypes = (await read(1))[0];
      expect([...(await read(nTypes))]).toContain(1); // security type None
      send(Buffer.from([1]));
      expect((await read(4)).readUInt32BE(0)).toBe(0); // security result: OK
      send(Buffer.from([1])); // ClientInit: shared
      const init = await read(24);
      const width = init.readUInt16BE(0), height = init.readUInt16BE(2), bpp = init[4] / 8;
      await read(init.readUInt32BE(20)); // the desktop's name
      expect([width, height]).toEqual([3840, 2160]); // the whole screen, no clip
      expect(bpp).toBeGreaterThanOrEqual(2);
      const encodings = Buffer.alloc(8); encodings[0] = 2; encodings.writeUInt16BE(1, 2); encodings.writeInt32BE(0, 4); // SetEncodings: Raw only
      send(encodings);
      const request = Buffer.alloc(10); request[0] = 3; request[1] = 0; request.writeUInt16BE(0, 2); request.writeUInt16BE(0, 4); request.writeUInt16BE(96, 6); request.writeUInt16BE(96, 8); // all of the 96x96 corner
      send(request);
      const head = await read(4);
      expect(head[0]).toBe(0); // FramebufferUpdate
      let pixels = 0, lit = 0;
      for (let r = 0; r < head.readUInt16BE(2); r++) {
        const rect = await read(12);
        expect(rect.readInt32BE(8)).toBe(0); // Raw
        const data = await read(rect.readUInt16BE(4) * rect.readUInt16BE(6) * bpp);
        pixels += data.length;
        lit += data.filter((b) => b !== 0).length;
      }
      expect(pixels).toBeGreaterThanOrEqual(96 * 96 * bpp); // the corner asked for (x11vnc may add small rectangles)
      expect(lit).toBeGreaterThan(0); // Chrome's window is in the corner: not a black screen

      // The window as the screen sees it: inside the screen and (within Chrome's 1 pixel) all of it.
      await until(() => requests.some((r) => r.path === '/size'), 'the check page reporting its size');
      const display = await ensureDisplay(), auth = displayAuth();
      if (display && auth && fs.existsSync('/usr/bin/xwininfo')) {
        const wins = chromeWindows(display, auth, profile);
        console.log('the plain Chrome\'s windows (w, h, x, y):', JSON.stringify(wins));
        const big = wins.filter(([w, h]) => w > 100 && h > 100);
        expect(big).toHaveLength(1);
        const [w, h, x, y] = big[0];
        expect([x, y]).toEqual([0, 0]);
        expect(w).toBeLessThanOrEqual(SCREEN.w);
        expect(w).toBeGreaterThanOrEqual(SCREEN.w - 2);
        expect(h).toBeLessThanOrEqual(SCREEN.h);
        expect(h).toBeGreaterThanOrEqual(SCREEN.h - 2);
      } else console.log('xwininfo (x11-utils) is not installed: the window check is left to the page\'s own report');
      // A click in the middle of the screen, the way the Dev Console sends one (RFB PointerEvent: press, then release).
      const pointer = (mask: number) => { const b = Buffer.alloc(6); b[0] = 5; b[1] = mask; b.writeUInt16BE(SCREEN.w / 2, 2); b.writeUInt16BE(SCREEN.h / 2, 4); send(b); };
      pointer(0); await sleep(100); pointer(1); await sleep(100); pointer(0);
      await until(() => requests.some((r) => r.path === '/popsize'), 'the popup reporting where it landed');
      expect(ss('-lnt')).toEqual([]);
      expect(ss('-lnu')).toEqual([]);
      const dirs = fs.readdirSync(path.join(scratch, 'wheel')).filter((n) => n.startsWith('w-'));
      expect(dirs).toHaveLength(1);
      expect(fs.statSync(path.join(scratch, 'wheel')).mode & 0o777).toBe(0o700);
      expect(fs.statSync(path.join(scratch, 'wheel', dirs[0])).mode & 0o777).toBe(0o700);

      // The profile carried over: the plain Chrome sent the helper's cookie, and moved on to /done.
      await until(() => requests.some((r) => r.path === '/done'), 'the plain Chrome reaching /done');
      const second = requests.filter((r) => r.path === '/set')[1];
      // The window fills the screen exactly (Chrome keeps a window 1 pixel short of the screen's size, so it isn't taken for a
      // full-screen one), and the page lays out as in a 1920x1080 window at scale 2.
      const size = requests.find((r) => r.path === '/size')!.q;
      console.log('the check page:', JSON.stringify(size), 'its popup:', JSON.stringify(requests.find((r) => r.path === '/popsize')?.q));
      expect(size.dpr).toBe(2);
      expect(size.iw).toBe(1920);
      expect([size.sw, size.sh]).toEqual([SCREEN.w / 2, SCREEN.h / 2]);
      expect([size.x, size.y]).toEqual([0, 0]);
      expect(size.ow * 2).toBeLessThanOrEqual(SCREEN.w);
      expect(size.ow * 2).toBeGreaterThanOrEqual(SCREEN.w - 2);
      expect(size.oh * 2).toBeLessThanOrEqual(SCREEN.h);
      expect(size.oh * 2).toBeGreaterThanOrEqual(SCREEN.h - 2);
      // The popup landed inside the screen.
      const pop = requests.find((r) => r.path === '/popsize')!.q;
      expect(pop.dpr).toBe(2);
      expect(pop.x).toBeGreaterThanOrEqual(0);
      expect(pop.y).toBeGreaterThanOrEqual(0);
      expect((pop.x + pop.ow) * 2).toBeLessThanOrEqual(SCREEN.w);
      expect((pop.y + pop.oh) * 2).toBeLessThanOrEqual(SCREEN.h);
      expect(second.cookie).toContain('a=1');
      expect(second.ua).not.toMatch(/Headless/i);
      await sleep(1500);

      await wheel.giveBack('/p', 'k1');
      expect(wheel.active()).toBe(false);
      expect(hub.wheelHeld()).toBe(false);
      expect(ws.readyState).toBe(3);
      expect(fs.readdirSync(path.join(scratch, 'wheel'))).toEqual([]); // the folder, the socket and the pid file are all gone
      expect(pgrep('x11vnc').filter((p) => ours(cmdline(p)))).toEqual([]);

      // The helper's Chrome is back on the page he ended on, with both cookies.
      const look = await hub.look(key);
      expect(look.url).toBe(base + '/done');
      const lastDone = requests.filter((r) => r.path === '/done').at(-1)!;
      expect(lastDone.cookie).toContain('a=1');
      expect(lastDone.cookie).toContain('b=1');
      console.log('requests:', JSON.stringify(requests.map((r) => [r.path, r.cookie])));
    } finally {
      await wheel.shutdown();
      await hub.close();
      stopDisplay();
    }
    // Everything is gone.
    await until(() => pgrep(`--user-data-dir=${profile}`).length === 0, 'Chrome gone', 15_000);
    expect(pgrep(scratch)).toEqual([]);
    expect(ss('-lnt')).toEqual([]);
  }, 180_000);

  it('a hard kill of the process that started a program takes it along (setpriv --pdeathsig KILL, started from Node the way the wheel does)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwpdeath-'));
    try {
      const script = path.join(dir, 'parent.mjs');
      fs.writeFileSync(script, "import { spawn } from 'node:child_process';\nconst c = spawn('/usr/bin/setpriv', ['--pdeathsig', 'KILL', '--', '/usr/bin/sleep', '4321.5'], { stdio: 'ignore' });\nconsole.log(c.pid);\nsetInterval(() => {}, 1000);\n");
      const parent = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'ignore'] });
      const pid = await new Promise<number>((resolve) => parent.stdout.once('data', (d: Buffer) => resolve(Number(String(d).trim()))));
      const alive = (n: number) => { try { process.kill(n, 0); return true; } catch { return false; } };
      expect(cmdline(pid)).toEqual(['/usr/bin/sleep', '4321.5']); // setpriv became the program: the pid is the program's
      parent.kill('SIGKILL');
      await until(() => !alive(pid), 'the program ending with its parent', 10_000);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
});
