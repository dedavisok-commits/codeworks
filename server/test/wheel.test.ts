import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import Database from 'better-sqlite3';
import type { WebSocket } from 'ws';
import type { WheelStart } from '../src/services/browser.js';
import { PlainError } from '../src/lib/plainError.js';
import { Wheel, WHEEL_NEEDS_X11VNC, SCALE, SCREEN, WINDOW, chromeArgs, endedOn, logSafeUrls, lastSession, lastVisit, sessionEnd, vncArgs, type TakeOptions, type WheelDeps, type WheelHost } from '../src/services/wheel.js';

// Take the wheel (services/wheel.ts): the state machine with fake programs. Nothing here starts Chrome, x11vnc or an
// invisible screen; the live test (wheelLive.test.ts, CODEWORKS_LIVE_WHEEL=1) runs the real ones on a throwaway profile.

/** A program that can be started and stopped: quits on SIGTERM (after a tick) unless `stubborn`, always on SIGKILL. */
class FakeProc extends EventEmitter {
  pid = 1000 + Math.floor(Math.random() * 9000);
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  signals: string[] = [];
  stubborn = false;
  wrapped: string[] | null = null;
  constructor(public cmd: string, public args: string[], public env: NodeJS.ProcessEnv) { super(); }
  kill(sig: NodeJS.Signals = 'SIGTERM') {
    this.signals.push(sig);
    if (sig === 'SIGTERM' && this.stubborn) return true;
    setTimeout(() => this.die(sig), 1);
    return true;
  }
  die(sig: NodeJS.Signals | null = null) {
    if (this.exitCode !== null || this.signalCode !== null) return;
    if (sig) this.signalCode = sig; else this.exitCode = 1;
    this.emit('exit', this.exitCode, this.signalCode);
  }
}
const asProc = (p: FakeProc) => p as unknown as ChildProcess;

const PA = '/proj/a';
const PB = '/proj/b';
const START: WheelStart = { url: 'https://dash.example.com/projects/1?x=1', profileDir: '/tmp/fake-profile', proxyUrl: 'http://127.0.0.1:45678', sandboxed: true, display: ':97', auth: '/tmp/fake-auth' };

class FakeHost implements WheelHost {
  rawFail: string | null = null;
  calls: string[] = [];
  start: WheelStart = { ...START };
  failStart: string | null = null;
  async startWheel(key: string) { this.calls.push(`start:${key}`); if (this.rawFail) throw new Error(this.rawFail);
    if (this.failStart) throw new PlainError(this.failStart, 503); return this.start; }
  endWheel() { this.calls.push('end'); }
  releaseDisplay() { this.calls.push('release'); }
  async chromeGone() { this.calls.push('gone'); }
}

let base = '';
let clock = 1_000_000;
let host: FakeHost;
let procs: FakeProc[];
let vncServers: net.Server[];
let behave: { vncDies: boolean; chromeDies: boolean; noVnc: boolean; urlFrom: string | null };
let events: string[];

function deps(extra: Partial<WheelDeps> = {}): Partial<WheelDeps> {
  return {
    host, baseDir: base, now: () => clock, idleMs: 15 * 60_000, tickMs: 5, termMs: 50, graceMs: 0, settleMs: 0, socketMs: 2000,
    chromePath: () => '/usr/bin/fake-chrome', vncPath: '/usr/bin/fake-x11vnc', haveVnc: () => !behave.noVnc, setpriv: null, log: () => undefined, procs: { list: () => [], read: () => null },
    lastUrl: () => behave.urlFrom,
    spawn: (cmd0, args0, env) => {
      // Through setpriv --pdeathsig KILL --, the program is what comes after the --; the wrapper is kept for the test that looks at it.
      const wrapped = cmd0.endsWith('setpriv') ? [cmd0, ...args0] : null;
      const cmd = wrapped ? args0[args0.indexOf('--') + 1] : cmd0;
      const args = wrapped ? args0.slice(args0.indexOf('--') + 2) : args0;
      const p = Object.assign(new FakeProc(cmd, args, env), { wrapped });
      procs.push(p);
      const isVnc = cmd.includes('x11vnc');
      events.push(`spawn:${isVnc ? 'vnc' : 'chrome'}`);
      p.once('exit', () => events.push(`exit:${isVnc ? 'vnc' : 'chrome'}`));
      if (isVnc) {
        if (behave.vncDies) setTimeout(() => p.die(), 1);
        else {
          // The real x11vnc makes the unix socket and says RFB on it; this stand-in does the same and echoes what it is sent.
          const sock = args[args.indexOf('-unixsock') + 1];
          const srv = net.createServer((c) => { c.write('RFB 003.008\n'); c.on('data', (d) => c.write(Buffer.concat([Buffer.from('echo:'), d]))); c.on('error', () => undefined); });
          vncServers.push(srv);
          srv.listen(sock);
          p.once('exit', () => srv.close());
        }
      } else if (behave.chromeDies) setTimeout(() => p.die(), 1);
      return asProc(p);
    },
    ...extra,
  };
}

let reopened: string[];
let running = true;
function opts(over: Partial<TakeOptions> = {}): TakeOptions {
  return {
    jobId: 'k1', project: PA, key: 'sess:console-k1', jobUrl: 'https://console.example.com/start',
    running: () => running,
    reopen: async (u) => { events.push('reopen'); reopened.push(u); },
    ...over,
  };
}
const v0 = () => vnc().args;
const chrome = () => procs.find((p) => !p.cmd.includes('x11vnc'))!;
const vnc = () => procs.find((p) => p.cmd.includes('x11vnc'))!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => unknown, what: string, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`${what}: not within ${ms} ms`); await sleep(5); }
}

/** Just enough of a ws socket for the bridge. */
class FakeWs extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  sent: Buffer[] = [];
  closedWith: [number, string] | null = null;
  send(d: Buffer, _o?: unknown, cb?: () => void) { this.sent.push(Buffer.from(d)); cb?.(); }
  close(code: number, reason: string) { this.closedWith = [code, reason]; this.readyState = 3; this.emit('close'); }
  terminate() { this.readyState = 3; this.emit('close'); }
}
const asWs = (w: FakeWs) => w as unknown as WebSocket;

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'cwwheel-'));
  clock = 1_000_000;
  host = new FakeHost();
  procs = []; vncServers = []; reopened = []; events = [];
  running = true;
  behave = { vncDies: false, chromeDies: false, noVnc: false, urlFrom: 'https://dash.example.com/after-the-check' };
});
afterEach(() => {
  for (const s of vncServers) s.close();
  fs.rmSync(base, { recursive: true, force: true });
});

describe('take, hold and hand back', () => {
  it('closes the helper\'s Chrome, starts a plain Chrome and x11vnc, and hands back to the page the owner ended on', async () => {
    const w = new Wheel(deps());
    const changes: string[] = [];
    w.onChange((e) => changes.push(`${e.jobId}:${w.infoFor(e.project, e.jobId)?.state ?? '-'}`));
    expect(w.active()).toBe(false);
    await w.take(opts());
    expect(w.active()).toBe(true);
    expect(w.holds(PA, 'k1')).toBe(true);
    expect(w.holder()).toEqual({ project: PA, jobId: 'k1' });
    expect(w.infoFor(PA, 'k1')).toEqual({ state: 'held' });
    expect(host.calls).toEqual(['start:sess:console-k1']);
    // The private folder: new, owner-only; the socket is in it.
    const dirs = fs.readdirSync(base).filter((n) => n.startsWith('w-'));
    expect(dirs).toHaveLength(1);
    expect(fs.statSync(base).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.join(base, dirs[0])).mode & 0o777).toBe(0o700);
    // Chrome started on the recorded address, with the display and key of the invisible screen.
    expect(chrome().args.at(-1)).toBe(START.url);
    expect(chrome().args.at(-2)).toBe('--');
    expect(chrome().env.DISPLAY).toBe(':97');
    expect(chrome().env.XAUTHORITY).toBe('/tmp/fake-auth');

    await w.giveBack(PA, 'k1');
    expect(w.active()).toBe(false);
    expect(w.infoFor(PA, 'k1')).toBeUndefined();
    expect(reopened).toEqual(['https://dash.example.com/after-the-check']);
    // x11vnc quit first, then Chrome (given time to save the profile), then the hub took Chrome back, then the page opened again.
    expect(vnc().signals).toEqual(['SIGTERM']);
    expect(chrome().signals).toEqual(['SIGTERM']);
    expect(events.indexOf('exit:vnc')).toBeLessThan(events.indexOf('exit:chrome'));
    expect(events.indexOf('exit:chrome')).toBeLessThan(events.indexOf('reopen'));
    expect(host.calls).toEqual(['start:sess:console-k1', 'gone', 'end', 'release']);
    expect(fs.readdirSync(base).filter((n) => n !== 'wheel.pids' || false)).toEqual([]);
    expect(changes[0]).toBe('k1:taking');
    expect(changes).toContain('k1:held');
    expect(changes).toContain('k1:returning');
  });

  it('starts Chrome with no remote control and no disguise, behind the proxy gate; x11vnc with only a unix socket', async () => {
    const w = new Wheel(deps());
    await w.take(opts());
    const c = chrome().args.join(' ');
    expect(c).not.toMatch(/remote-debugging|enable-automation|AutomationControlled|headless|disable-blink|user-agent|useragent/i);
    expect(chrome().args).toEqual(expect.arrayContaining([
      '--user-data-dir=/tmp/fake-profile', '--password-store=basic', '--no-first-run', '--no-default-browser-check', '--disable-dev-shm-usage',
      '--proxy-server=http://127.0.0.1:45678', '--proxy-bypass-list=<-loopback>', '--window-position=0,0', '--window-size=1920,1080',
      '--disable-extensions', '--disable-features=MediaRouter,DialMediaRouteProvider', '--force-device-scale-factor=2',
    ]));
    // The address comes after `--` (Chrome reads no switch past it), and the whole screen is shown (no clip: a popup can land anywhere on it).
    expect(chrome().args.slice(-2)).toEqual(['--', START.url]);
    expect(v0()).not.toContain('-clip');
    expect(chrome().args).not.toContain('--no-sandbox');
    const v = vnc().args;
    expect(v[v.indexOf('-rfbport') + 1]).toBe('0');
    expect(v).toContain('-unixsock');
    expect(v.slice(v.indexOf('-unixsock') + 1)[0]).toMatch(/\/w-[^/]+\/vnc\.sock$/);
    expect(v).not.toContain('-localhost'); // it would refuse every unix-socket client
    expect(v[v.indexOf('-rfbportv6') + 1]).toBe('-1'); // with -no6: the one combination that leaves no TCP listener at all
    expect(v).not.toContain('-noipv6'); // it brings a [::]:5900 listener back
    expect(v).toEqual(expect.arrayContaining(['-norc', '-no6', '-nopw', '-forever', '-shared', '-noremote', '-nocmds', '-quiet']));
    expect(v[v.indexOf('-display') + 1]).toBe(':97');
    expect(v[v.indexOf('-auth') + 1]).toBe('/tmp/fake-auth'); // by path: the key itself is never read here
    expect(v).not.toContain('-passwd');
    expect(v).not.toContain('-listen'); // no address to listen on at all
    await w.giveBack(PA, 'k1');
  });

  it('sizes the window to fill the screen exactly: --window-size is in device-independent pixels, so it is the screen divided by the scale', () => {
    // 2026-11-11: --window-size=3840,2160 with --force-device-scale-factor=2 made a 7680x4320 window on the 3840x2160 screen; the
    // Dev Console showed only its top-left quarter (claude.ai's centred sign-in sat at the right edge) and nothing could be reached.
    expect(SCREEN).toEqual({ w: 3840, h: 2160 });
    expect(SCALE).toBe(2);
    expect(WINDOW).toEqual({ w: 1920, h: 1080 });
    const a = chromeArgs(START, 'https://a.test/');
    const one = (name: string) => { const v = a.filter((x) => x.startsWith(`--${name}=`)); expect(v).toHaveLength(1); return v[0].slice(name.length + 3); };
    const [w, h] = one('window-size').split(',').map(Number);
    const scale = Number(one('force-device-scale-factor'));
    expect([w * scale, h * scale]).toEqual([SCREEN.w, SCREEN.h]);
    expect(one('window-position')).toBe('0,0');
    expect(a).not.toContain('--start-maximized'); // no window manager on the invisible screen: Chrome then makes a small window
    expect(a).not.toContain('--start-fullscreen'); // it hides the address bar and tabs he needs
  });

  it('adds --no-sandbox only where Chrome\'s own sandbox does not work', () => {
    expect(chromeArgs({ ...START, sandboxed: false }, 'https://a.test/')).toContain('--no-sandbox');
    expect(chromeArgs(START, 'https://a.test/')).not.toContain('--no-sandbox');
    expect(vncArgs(START, '/x/s.sock')).toEqual(expect.arrayContaining(['-rfbport', '0', '-unixsock', '/x/s.sock']));
  });

  it('uses the job\'s start page when the tab had none (a blank or error page)', async () => {
    host.start = { ...START, url: 'about:blank' };
    behave.urlFrom = null;
    const w = new Wheel(deps());
    await w.take(opts());
    expect(chrome().args.at(-1)).toBe('https://console.example.com/start');
    await w.giveBack(PA, 'k1');
    expect(reopened).toEqual(['https://console.example.com/start']);
  });

  it('goes back to the address recorded at the take when the history shows no newer page', async () => {
    behave.urlFrom = null;
    const w = new Wheel(deps());
    await w.take(opts());
    await w.giveBack(PA, 'k1');
    expect(reopened).toEqual([START.url]);
  });

  it('tries the recorded address and then the start page when the page he ended on will not open', async () => {
    const w = new Wheel(deps());
    const seen: string[] = [];
    await w.take(opts({ reopen: async (u) => { seen.push(u); if (u.includes('after-the-check') || u === START.url) throw new Error('That address is off limits to the browser.'); } }));
    await w.giveBack(PA, 'k1');
    expect(seen).toEqual(['https://dash.example.com/after-the-check', START.url, 'https://console.example.com/start']);
    expect(w.infoFor(PA, 'k1')).toBeUndefined(); // the last one opened: no error to show
  });

  it('says so when no page could be opened again, and still hands everything back', async () => {
    const w = new Wheel(deps());
    await w.take(opts({ reopen: async () => { throw new Error('Chrome would not start'); } }));
    await w.giveBack(PA, 'k1');
    expect(w.active()).toBe(false);
    expect(w.infoFor(PA, 'k1')?.error).toBe("The job's page could not be opened again. The helper's next look opens it again."); // the reason stays in the log
    expect(host.calls).toContain('end');
  });

  it('a job that ended while he drove is handed back without opening its tab', async () => {
    const w = new Wheel(deps());
    await w.take(opts());
    running = false;
    await w.giveBack(PA, 'k1');
    expect(reopened).toEqual([]);
    expect(host.calls).toEqual(['start:sess:console-k1', 'gone', 'end', 'release']);
    expect(w.active()).toBe(false);
  });

  it('leaves Chrome running a moment after the hand back is asked for, so it saves the page it is on', async () => {
    const w = new Wheel(deps({ settleMs: 150 }));
    await w.take(opts());
    const t0 = Date.now();
    const done = w.giveBack(PA, 'k1');
    await sleep(60);
    expect(chrome().signals).toEqual([]); // still running
    expect(vnc().signals).toEqual(['SIGTERM']); // the screen sharing is already gone
    await done;
    expect(Date.now() - t0).toBeGreaterThanOrEqual(140);
    expect(chrome().signals).toEqual(['SIGTERM']);
  });

  it('does not wait when Chrome closes by itself during the wait, or when the start failed', async () => {
    const w = new Wheel(deps({ settleMs: 5000 }));
    await w.take(opts());
    const t0 = Date.now();
    const done = w.giveBack(PA, 'k1');
    await sleep(30);
    chrome().die();
    await done;
    // Under the 5 s settle wait it didn't sit through (settleMs above); 2 s was tight for a box at load 20 to 50.
    expect(Date.now() - t0).toBeLessThan(4000);
    behave.vncDies = true;
    const t1 = Date.now();
    await expect(w.take(opts())).rejects.toBeDefined();
    expect(Date.now() - t1).toBeLessThan(4000);
  });

  it('Chrome that will not quit on SIGTERM gets SIGKILL after the wait', async () => {
    const w = new Wheel(deps());
    await w.take(opts());
    chrome().stubborn = true;
    await w.giveBack(PA, 'k1');
    expect(chrome().signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(reopened).toHaveLength(1);
  });

  it('only one wheel at a time, across jobs; a second take is refused plainly, and works after the hand back', async () => {
    const w = new Wheel(deps());
    await w.take(opts());
    await expect(w.take(opts({ jobId: 'k2', project: PB, key: 'other:console-k2' }))).rejects.toMatchObject({ statusCode: 409, message: expect.stringMatching(/already taken for another job/) });
    await expect(w.take(opts())).rejects.toMatchObject({ message: 'You already have the wheel for this job.' });
    expect(procs.filter((p) => p.cmd.includes('chrome'))).toHaveLength(1);
    await w.giveBack(PA, 'k1');
    await w.take(opts({ jobId: 'k2', project: PB, key: 'other:console-k2' }));
    expect(w.holder()).toEqual({ project: PB, jobId: 'k2' });
    await w.giveBack(PB, 'k2');
  });

  it('handing back a wheel nobody holds is a plain refusal', async () => {
    const w = new Wheel(deps());
    await expect(w.giveBack(PA, 'k1')).rejects.toMatchObject({ statusCode: 409, message: 'Nobody has the wheel for this job.' });
    await w.take(opts());
    await expect(w.giveBack(PA, 'k9')).rejects.toMatchObject({ statusCode: 409 });
    await w.giveBack(PA, 'k1');
  });

  it('two hand-backs at once do the work once', async () => {
    const w = new Wheel(deps());
    await w.take(opts());
    await Promise.all([w.giveBack(PA, 'k1'), w.giveBack(PA, 'k1')]);
    expect(reopened).toHaveLength(1);
    expect(chrome().signals).toEqual(['SIGTERM']);
  });
});

describe('when it cannot start', () => {
  it('without x11vnc: a plain explanation, and the browser is not touched', async () => {
    behave.noVnc = true;
    const w = new Wheel(deps());
    await expect(w.take(opts())).rejects.toMatchObject({ statusCode: 503, message: WHEEL_NEEDS_X11VNC });
    expect(host.calls).toEqual([]);
    expect(w.active()).toBe(false);
    expect(w.infoFor(PA, 'k1')?.error).toBe(WHEEL_NEEDS_X11VNC);
  });

  it('x11vnc dying at once: everything is taken apart, the job\'s page is opened again, and the error is kept for the window', async () => {
    behave.vncDies = true;
    const w = new Wheel(deps());
    await expect(w.take(opts())).rejects.toMatchObject({ message: expect.stringMatching(/x11vnc\) did not start/) });
    expect(w.active()).toBe(false);
    expect(chrome().signals.length).toBeGreaterThan(0);
    expect(host.calls).toContain('end');
    expect(reopened).toHaveLength(1);
    expect(w.infoFor(PA, 'k1')?.error).toMatch(/did not start/);
    expect(fs.readdirSync(base).filter((n) => n !== 'wheel.pids' || false)).toEqual([]);
    // The next try starts clean and forgets the old error.
    behave.vncDies = false;
    expect(w.infoFor(PA, 'k1')?.error).toBeDefined();
    await w.take(opts());
    expect(w.infoFor(PA, 'k1')).toEqual({ state: 'held' });
    await w.giveBack(PA, 'k1');
  });

  it('Chrome dying at once is a failed start too', async () => {
    behave.chromeDies = true;
    const w = new Wheel(deps({ graceMs: 40 }));
    await expect(w.take(opts())).rejects.toMatchObject({ message: "Chrome didn't start." });
    expect(w.active()).toBe(false);
    expect(host.calls).toContain('end');
  });

  it('the browser refusing to give up its Chrome leaves nothing running and nothing to reopen', async () => {
    host.failStart = "The invisible screen isn't running (it needs Xvfb).";
    const w = new Wheel(deps());
    await expect(w.take(opts())).rejects.toMatchObject({ message: host.failStart });
    expect(w.active()).toBe(false);
    expect(procs).toHaveLength(0);
    expect(reopened).toEqual([]);
    expect(w.infoFor(PA, 'k1')?.error).toBe(host.failStart);
  });
});

describe('it ends by itself', () => {
  it('after 15 minutes without input from the owner; his pings keep it going', async () => {
    const w = new Wheel(deps());
    await w.take(opts());
    const ws = new FakeWs();
    expect(w.attach(asWs(ws), PA, 'k1')).toBe(true); // someone is watching all the time
    await until(() => ws.sent.length > 0, 'the screen answering');
    clock += 10 * 60_000;
    await sleep(30);
    expect(w.active()).toBe(true);
    expect(w.activity(PA, 'k1')).toBe(true); // he moved the mouse
    clock += 10 * 60_000;
    await sleep(30);
    expect(w.active()).toBe(true); // 10 minutes since the ping
    clock += 6 * 60_000;
    await until(() => !w.active(), 'the idle hand-back');
    expect(w.infoFor(PA, 'k1')?.error).toMatch(/15 minutes without any input/);
    expect(reopened).toHaveLength(1);
    expect(ws.closedWith?.[0]).toBe(4410);
  });

  it('after 15 minutes with nobody watching, even with input pings', async () => {
    const w = new Wheel(deps());
    await w.take(opts());
    clock += 14 * 60_000;
    w.activity(PA, 'k1');
    await sleep(30);
    expect(w.active()).toBe(true);
    clock += 2 * 60_000;
    w.activity(PA, 'k1');
    await until(() => !w.active(), 'the unwatched hand-back');
    expect(reopened).toHaveLength(1);
  });

  it('a pinged viewer that watches all along keeps the "nobody watching" clock at zero', async () => {
    const w = new Wheel(deps());
    await w.take(opts());
    const ws = new FakeWs();
    w.attach(asWs(ws), PA, 'k1');
    for (let i = 0; i < 4; i++) { clock += 14 * 60_000; w.activity(PA, 'k1'); await sleep(20); }
    expect(w.active()).toBe(true);
    await w.giveBack(PA, 'k1');
  });

  it('when Chrome is closed by the owner himself', async () => {
    const w = new Wheel(deps());
    await w.take(opts());
    chrome().die();
    await until(() => !w.active(), 'the hand-back after Chrome closed');
    expect(reopened).toHaveLength(1);
  });

  it('when x11vnc stops, with a plain note', async () => {
    const w = new Wheel(deps());
    await w.take(opts());
    vnc().die();
    await until(() => !w.active(), 'the hand-back after x11vnc stopped');
    expect(w.infoFor(PA, 'k1')?.error).toMatch(/screen sharing stopped/);
    expect(reopened).toHaveLength(1);
  });

  it('on shutdown: viewers cut, x11vnc and Chrome ended, the folder gone, the browser freed, and CodeWorks\' Chrome not started again', async () => {
    const w = new Wheel(deps());
    await w.take(opts());
    const ws = new FakeWs();
    w.attach(asWs(ws), PA, 'k1');
    await w.shutdown();
    expect(w.active()).toBe(false);
    expect(vnc().signals).toEqual(['SIGTERM']);
    expect(chrome().signals).toEqual(['SIGTERM']);
    expect(fs.readdirSync(base).filter((n) => n !== 'wheel.pids' || false)).toEqual([]);
    expect(host.calls).toContain('end');
    expect(reopened).toEqual([]);
    expect(ws.readyState).toBe(3);
    await w.shutdown(); // twice is harmless
  });

  it('killNow (the process exiting) kills both programs and removes the folder at once', async () => {
    const w = new Wheel(deps());
    await w.take(opts());
    w.killNow();
    expect(vnc().signals).toEqual(['SIGKILL']);
    expect(chrome().signals).toEqual(['SIGKILL']);
    expect(fs.readdirSync(base).filter((n) => n !== 'wheel.pids' || false)).toEqual([]);
    await sleep(10);
    await w.shutdown();
  });
});

describe('the viewer bridge', () => {
  it('is refused unless that job holds the wheel', async () => {
    const w = new Wheel(deps());
    const ws = new FakeWs();
    expect(w.attach(asWs(ws), PA, 'k1')).toBe(false);
    await w.take(opts());
    expect(w.attach(asWs(new FakeWs()), PB, 'k2')).toBe(false);
    await w.giveBack(PA, 'k1');
    expect(w.attach(asWs(new FakeWs()), PA, 'k1')).toBe(false);
  });

  it('carries binary frames both ways to the unix socket, and ignores text frames', async () => {
    const w = new Wheel(deps());
    await w.take(opts());
    const ws = new FakeWs();
    expect(w.attach(asWs(ws), PA, 'k1')).toBe(true);
    await until(() => Buffer.concat(ws.sent).toString().includes('RFB 003.008'), 'the greeting');
    ws.emit('message', Buffer.from('hello'), true);
    ws.emit('message', Buffer.from('not rfb'), false); // text: dropped
    await until(() => Buffer.concat(ws.sent).toString().includes('echo:hello'), 'the echo');
    expect(Buffer.concat(ws.sent).toString()).not.toContain('not rfb');
    ws.emit('close');
    await w.giveBack(PA, 'k1');
  });

  it('the viewer is closed with a plain reason when the wheel is handed back', async () => {
    const w = new Wheel(deps());
    await w.take(opts());
    const ws = new FakeWs();
    w.attach(asWs(ws), PA, 'k1');
    await w.giveBack(PA, 'k1');
    expect(ws.closedWith).toEqual([4410, 'The wheel was handed back']);
  });
});

describe('the page he ended on (the profile\'s history)', () => {
  let profile = '';
  const CHROME_EPOCH = 11_644_473_600_000;
  const chromeTime = (ms: number) => (ms + CHROME_EPOCH) * 1000;
  /** Chrome keeps History in WAL mode and has it open: the rows may sit in the -wal file only. `keepOpen` leaves it so. */
  function history(rows: Array<{ url: string; at: number; transition: number }>, keepOpen = false) {
    fs.mkdirSync(path.join(profile, 'Default'), { recursive: true });
    const db = new Database(path.join(profile, 'Default', 'History'));
    db.pragma('journal_mode = WAL');
    db.pragma('wal_autocheckpoint = 0');
    db.exec('CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT); CREATE TABLE visits (id INTEGER PRIMARY KEY, url INTEGER, visit_time INTEGER, transition INTEGER)');
    rows.forEach((r, i) => {
      db.prepare('INSERT INTO urls (id, url) VALUES (?, ?)').run(i + 1, r.url);
      db.prepare('INSERT INTO visits (url, visit_time, transition) VALUES (?, ?, ?)').run(i + 1, chromeTime(r.at), r.transition);
    });
    if (!keepOpen) db.close();
    return db;
  }
  beforeEach(() => { profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cwprof-')); });
  afterEach(() => fs.rmSync(profile, { recursive: true, force: true }));

  it('is the newest top-level web page since the start: not a frame, not older, not chrome:// or a file', () => {
    history([
      { url: 'https://old.example.com/', at: 500, transition: 1 },
      { url: 'https://a.example.com/done', at: 2000, transition: 0x08000001 }, // typed, from the address bar
      { url: 'https://ads.example.com/frame', at: 3000, transition: 3 }, // an automatic frame
      { url: 'https://ads.example.com/frame2', at: 3100, transition: 4 }, // a manual frame
      { url: 'chrome://settings/', at: 3200, transition: 1 },
      { url: 'file:///etc/passwd', at: 3300, transition: 1 },
    ]);
    expect(lastVisit(profile, 1000)).toBe('https://a.example.com/done');
    expect(lastVisit(profile, 2500)).toBeNull();
  });

  it('reads rows that are only in the -wal file (Chrome has the History open and has not checkpointed)', () => {
    const db = history([{ url: 'https://wal.example.com/page', at: 2000, transition: 1 }], true);
    try {
      expect(fs.statSync(path.join(profile, 'Default', 'History-wal')).size).toBeGreaterThan(0);
      expect(lastVisit(profile, 1000)).toBe('https://wal.example.com/page');
    } finally { db.close(); }
  });

  it('is null when there is no history, and leaves no copy behind', () => {
    expect(lastVisit(profile, 0)).toBeNull();
    history([{ url: 'https://a.example.com/', at: 10, transition: 1 }]);
    const before = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('cwhist-')).length;
    expect(lastVisit(profile, 0)).toBe('https://a.example.com/');
    expect(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('cwhist-')).length).toBeLessThanOrEqual(before);
  });
});

describe('job numbers repeat from project to project: the wheel is keyed by both', () => {
  it('another project\'s k1 neither sees, watches, pings, ends nor inherits the holder\'s wheel', async () => {
    const w = new Wheel(deps());
    await w.take(opts()); // project A's k1
    expect(w.holds(PA, 'k1')).toBe(true);
    expect(w.holds(PB, 'k1')).toBe(false);
    expect(w.infoFor(PB, 'k1')).toBeUndefined();
    expect(w.activity(PB, 'k1')).toBe(false);
    expect(w.attach(asWs(new FakeWs()), PB, 'k1')).toBe(false);
    await expect(w.giveBack(PB, 'k1')).rejects.toMatchObject({ statusCode: 409, message: 'Nobody has the wheel for this job.' });
    w.jobEnded(PB, 'k1'); // B's k1 ending is none of A's business
    await sleep(30);
    expect(w.holds(PA, 'k1')).toBe(true);
    expect(w.activity(PA, 'k1')).toBe(true);
    // B's k1 cannot take it either while A has it, and the refusal doesn't name A's job.
    await expect(w.take(opts({ project: PB }))).rejects.toMatchObject({ statusCode: 409, message: 'The wheel is already taken for another job. Hand it back first.' });
    await w.giveBack(PA, 'k1');
  });

  it('the last error of one project\'s k1 never shows under another\'s', async () => {
    const w = new Wheel(deps());
    host.failStart = 'The invisible screen isn\'t running (it needs Xvfb).';
    await expect(w.take(opts())).rejects.toBeDefined();
    expect(w.infoFor(PA, 'k1')?.error).toBeDefined();
    expect(w.infoFor(PB, 'k1')).toBeUndefined();
  });
});

describe('a job that leaves approved while its wheel is held', () => {
  it('hands the wheel back without opening the job\'s page', async () => {
    const w = new Wheel(deps());
    await w.take(opts());
    running = false; // the job was finished, stopped or its session ended
    w.jobEnded(PA, 'k1');
    await until(() => !w.active(), 'the wheel handed back');
    expect(reopened).toEqual([]);
    expect(host.calls).toEqual(['start:sess:console-k1', 'gone', 'end', 'release']);
    expect(chrome().signals).toEqual(['SIGTERM']);
  });
});

describe('a hard kill of CodeWorks', () => {
  it('both programs are started through setpriv --pdeathsig KILL (and plainly when setpriv is not there)', async () => {
    const w = new Wheel(deps({ setpriv: '/usr/bin/setpriv' }));
    await w.take(opts());
    expect(chrome().wrapped?.slice(0, 4)).toEqual(['/usr/bin/setpriv', '--pdeathsig', 'KILL', '--']);
    expect(chrome().wrapped?.[4]).toBe('/usr/bin/fake-chrome');
    expect(vnc().wrapped?.slice(0, 5)).toEqual(['/usr/bin/setpriv', '--pdeathsig', 'KILL', '--', '/usr/bin/fake-x11vnc']);
    await w.giveBack(PA, 'k1');
    procs.length = 0;
    const plain = new Wheel(deps({ setpriv: null }));
    await plain.take(opts());
    expect(chrome().wrapped).toBeNull();
    await plain.giveBack(PA, 'k1');
  });

  it('a pid file names the programs while the wheel is held and goes with it', async () => {
    const w = new Wheel(deps());
    await w.take(opts());
    const info = JSON.parse(fs.readFileSync(path.join(base, 'wheel.pids'), 'utf8'));
    expect(info).toMatchObject({ owner: process.pid, vnc: vnc().pid, chrome: chrome().pid, profile: START.profileDir, chromePath: '/usr/bin/fake-chrome' });
    expect(fs.statSync(path.join(base, 'wheel.pids')).mode & 0o777).toBe(0o600);
    await w.giveBack(PA, 'k1');
    expect(fs.existsSync(path.join(base, 'wheel.pids'))).toBe(false);
  });

  describe('at the next start (reapLeftovers)', () => {
    const UID = process.getuid!();
    const entry = (pid: number, argv: string[], uid = UID) => [pid, { uid, argv }] as const;
    function fakeProc(rows: Array<readonly [number, { uid: number; argv: string[] }]>) {
      const m = new Map(rows);
      return { list: () => [...m.keys()], read: (pid: number) => m.get(pid) ?? null };
    }
    let killed: number[];
    let killSpy: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      killed = [];
      killSpy = vi.spyOn(process, 'kill').mockImplementation(((pid: number) => { killed.push(pid); return true; }) as typeof process.kill);
    });
    afterEach(() => killSpy.mockRestore());

    it('kills only x11vnc whose socket is in this wheel folder and the Chrome the pid file names on its profile; the folders and the file go', () => {
      fs.mkdirSync(path.join(base, 'w-old1'), { recursive: true });
      fs.writeFileSync(path.join(base, 'w-old1', 'vnc.sock'), '');
      fs.writeFileSync(path.join(base, 'keep.txt'), 'not a wheel folder');
      fs.writeFileSync(path.join(base, 'wheel.pids'), JSON.stringify({ owner: 999999, vnc: 4001, chrome: 4003, profile: '/home/x/profile', chromePath: '/opt/chrome/chrome' }));
      const w = new Wheel(deps({ procs: fakeProc([
        entry(4001, ['/usr/bin/fake-x11vnc', '-display', ':90', '-unixsock', path.join(base, 'w-old1', 'vnc.sock'), '-nopw']), // ours: killed
        entry(4002, ['/usr/bin/fake-x11vnc', '-display', ':0', '-unixsock', '/tmp/somebody-else.sock']), // another x11vnc: left
        entry(4003, ['/opt/chrome/chrome', '--user-data-dir=/home/x/profile', '--password-store=basic']), // the leftover Chrome: killed
        entry(4004, ['/opt/chrome/chrome', '--type=renderer', '--user-data-dir=/home/x/profile']), // its helper: killed
        entry(4005, ['/opt/chrome/chrome', '--user-data-dir=/home/x/profile-x']), // a profile that only starts the same: left
        entry(4006, ['/opt/chrome/chrome', '--user-data-dir=/home/x/profile', '--remote-debugging-pipe']), // a helper-run Chrome: left
        entry(4007, ['bash', '-c', 'ps | grep --user-data-dir=/home/x/profile']), // a shell that mentions it: left
        entry(4008, ['/usr/bin/fake-x11vnc', '-unixsock', path.join(base, 'w-old1', 'vnc.sock')], UID + 1), // someone else's: left
        entry(4009, ['/usr/bin/other-chrome', '--user-data-dir=/home/x/profile']), // another program: left
      ]) }));
      w.reapLeftovers();
      expect(killed.sort()).toEqual([4001, 4003, 4004]);
      expect(fs.readdirSync(base)).toEqual(['keep.txt']);
    });

    it('with no pid file only x11vnc in this folder can be named, and no Chrome is touched', () => {
      const w = new Wheel(deps({ procs: fakeProc([
        entry(5001, ['/usr/bin/fake-x11vnc', '-unixsock', path.join(base, 'w-zzz', 'vnc.sock')]),
        entry(5002, ['/usr/bin/fake-chrome', '--user-data-dir=/tmp/fake-profile']),
      ]) }));
      w.reapLeftovers();
      expect(killed).toEqual([5001]);
    });

    it('does nothing while this process holds the wheel', async () => {
      const w = new Wheel(deps({ procs: fakeProc([entry(6001, ['/usr/bin/fake-x11vnc', '-unixsock', path.join(base, 'w-q', 'vnc.sock')])]) }));
      await w.take(opts());
      w.reapLeftovers();
      expect(killed).toEqual([]);
      expect(fs.readdirSync(base).some((n) => n.startsWith('w-'))).toBe(true);
      killSpy.mockRestore();
      await w.giveBack(PA, 'k1');
    });
  });
});

describe('addresses on the command line', () => {
  it('only web addresses are accepted, and they come after --', () => {
    expect(() => chromeArgs(START, 'file:///etc/passwd')).toThrow(/not a web address/);
    expect(() => chromeArgs(START, '--remote-debugging-port=9222')).toThrow();
    expect(() => chromeArgs(START, 'javascript:alert(1)')).toThrow();
    expect(() => chromeArgs(START, '')).toThrow();
    const a = chromeArgs(START, 'https://a.example.com/x?y=1');
    expect(a.slice(-2)).toEqual(['--', 'https://a.example.com/x?y=1']);
    expect(a.filter((x) => !x.startsWith('--') && x !== 'https://a.example.com/x?y=1')).toEqual([]);
  });

  it('a take whose recorded address and start page are both not web addresses fails plainly, with nothing running', async () => {
    host.start = { ...START, url: 'chrome://newtab/' };
    const w = new Wheel(deps());
    await expect(w.take(opts({ jobUrl: 'ftp://files.example.com/' }))).rejects.toMatchObject({ message: 'This job has no web address to open.' });
    expect(procs).toHaveLength(0);
    expect(w.active()).toBe(false);
  });

  it('an address from the history that is not a web page is never opened again', async () => {
    behave.urlFrom = 'javascript:alert(1)';
    const w = new Wheel(deps());
    await w.take(opts());
    await w.giveBack(PA, 'k1');
    expect(reopened).toEqual([START.url]);
  });
});

describe('what reaches the web is a fixed sentence', () => {
  it('a raw error (a path, an errno) stays in the log, without the wheel folder; the reply, the job list and the error all say the same plain thing', async () => {
    const logs: string[] = [];
    host.rawFail = 'EACCES: permission denied, open \'/home/owner/.codeworks/wheel/w-abc/vnc.sock\'';
    const w = new Wheel(deps({ log: (m) => logs.push(m) }));
    const err = await w.take(opts()).then(() => null, (e: Error) => e);
    expect(err?.message).toBe("The wheel could not start. The details are in CodeWorks' log.");
    expect(w.infoFor(PA, 'k1')?.error).toBe("The wheel could not start. The details are in CodeWorks' log.");
    expect(logs.join('\n')).toContain('EACCES');
    for (const text of [err?.message ?? '', w.infoFor(PA, 'k1')?.error ?? '']) expect(text).not.toMatch(/EACCES|\.codeworks|vnc\.sock|\/home/);
  });

  it('a program that cannot be started keeps the wheel folder out of the log', async () => {
    const logs: string[] = [];
    const w = new Wheel(deps({
      log: (m) => logs.push(m),
      spawn: (cmd, args) => { throw new Error('spawn ' + cmd + ' ' + args.join(' ') + ' failed in ' + base); },
    }));
    await expect(w.take(opts())).rejects.toMatchObject({ message: "The wheel could not start. The details are in CodeWorks' log." });
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join('\n')).not.toContain(base);
    expect(logs.join('\n')).toContain('<wheel folder>');
  });

  it('the plain sentences of the browser and of this module still go through as they are', async () => {
    host.failStart = 'the owner has the wheel somewhere else.';
    const w = new Wheel(deps());
    await expect(w.take(opts())).rejects.toMatchObject({ message: 'the owner has the wheel somewhere else.', statusCode: 503 });
  });
});

describe('the page a Chrome session file ends on', () => {
  /** One session-file command: 2-byte size, 1-byte id, payload. */
  const cmd = (id: number, payload: Buffer) => { const h = Buffer.alloc(3); h.writeUInt16LE(payload.length + 1); h[2] = id; return Buffer.concat([h, payload]); };
  const nav = (tab: number, index: number, url: string) => {
    const u = Buffer.from(url);
    const body = Buffer.alloc(16 + Math.ceil(u.length / 4) * 4);
    body.writeInt32LE(tab, 4); body.writeInt32LE(index, 8); body.writeInt32LE(u.length, 12); u.copy(body, 16);
    body.writeUInt32LE(body.length - 4, 0);
    return cmd(6, body.subarray(0, 16 + u.length)); // the padding is not needed to read the address
  };
  const select = (tab: number, index: number) => { const b = Buffer.alloc(8); b.writeInt32LE(tab, 0); b.writeInt32LE(index, 4); return cmd(7, b); };
  const closed = (tab: number) => { const b = Buffer.alloc(16); b.writeInt32LE(tab, 0); return cmd(5, b); };
  const file = (...cmds: Buffer[]) => Buffer.concat([Buffer.from('SNSS'), Buffer.from([3, 0, 0, 0]), ...cmds]);

  it('reads a real Chrome session file: the page the plain Chrome ended on (it moved on from /a to /b by itself)', () => {
    expect(sessionEnd(fs.readFileSync(path.join(__dirname, 'fixtures', 'chrome-session.snss')))).toBe('http://127.0.0.1:36827/b');
  });

  it('is the selected navigation of the tab touched last', () => {
    expect(sessionEnd(file(nav(1, 0, 'https://a.example.com/'), nav(1, 1, 'https://a.example.com/next')))).toBe('https://a.example.com/next');
    // He went back: the earlier navigation is the one shown.
    expect(sessionEnd(file(nav(1, 0, 'https://a.example.com/'), nav(1, 1, 'https://a.example.com/next'), select(1, 0)))).toBe('https://a.example.com/');
    // Two tabs: the one he used last.
    expect(sessionEnd(file(nav(1, 0, 'https://one.example.com/'), nav(2, 0, 'https://two.example.com/'), nav(1, 1, 'https://one.example.com/x')))).toBe('https://one.example.com/x');
    // That tab was closed: nothing to say.
    expect(sessionEnd(file(nav(1, 0, 'https://one.example.com/'), closed(1)))).toBeNull();
  });

  it('is null for anything that is not a web page or not a session file, and never throws on damage', () => {
    expect(sessionEnd(file(nav(1, 0, 'chrome://newtab/')))).toBeNull();
    expect(sessionEnd(file(nav(1, 0, 'file:///etc/passwd')))).toBeNull();
    expect(sessionEnd(Buffer.from('not a session'))).toBeNull();
    expect(sessionEnd(Buffer.alloc(0))).toBeNull();
    const good = file(nav(1, 0, 'https://a.example.com/'));
    for (let n = 0; n < good.length; n++) expect(() => sessionEnd(good.subarray(0, n))).not.toThrow();
    expect(sessionEnd(file(Buffer.from([0xff, 0xff, 6, 1, 2, 3])))).toBeNull(); // a size past the end
  });

  it('lastSession takes the newest file touched since the start, and endedOn falls back to the history', () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cwprof2-'));
    try {
      const dir = path.join(profile, 'Default', 'Sessions');
      fs.mkdirSync(dir, { recursive: true });
      const old = path.join(dir, 'Session_1');
      const fresh = path.join(dir, 'Session_2');
      fs.writeFileSync(old, file(nav(1, 0, 'https://old.example.com/')));
      fs.utimesSync(old, new Date(1_000), new Date(1_000));
      expect(lastSession(profile, 5_000_000)).toBeNull(); // from before this wheel: not his
      fs.writeFileSync(fresh, file(nav(1, 0, 'https://fresh.example.com/')));
      expect(lastSession(profile, Date.now() - 60_000)).toBe('https://fresh.example.com/');
      expect(endedOn(profile, Date.now() - 60_000)).toBe('https://fresh.example.com/');
      fs.rmSync(fresh);
      expect(endedOn(profile, Date.now() - 60_000)).toBeNull();
      expect(lastSession(path.join(profile, 'nowhere'), 0)).toBeNull();
    } finally { fs.rmSync(profile, { recursive: true, force: true }); }
  });
});

describe('log lines', () => {
  it('keep only the origin and path of a web address: a query or fragment can carry a sign-in code', () => {
    expect(logSafeUrls('page.goto: net::ERR at https://accounts.example.com/o/oauth2/callback?code=SECRET&state=x then'))
      .toBe('page.goto: net::ERR at https://accounts.example.com/o/oauth2/callback?… then');
    expect(logSafeUrls('"http://a.test/p#access_token=T"')).toBe('"http://a.test/p?…"');
    expect(logSafeUrls('no address here')).toBe('no address here');
  });
});
