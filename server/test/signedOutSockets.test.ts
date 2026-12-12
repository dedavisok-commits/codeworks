import { afterAll, beforeAll, describe, expect, it, vi, type MockInstance } from 'vitest';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import net, { type AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { buildApp } from '../src/app.js';
import { setFeatureOnForTests } from '../src/features/loader.js';
import { Auth, RENEW_STEP_MS, SESSION_TTL_MS } from '../src/lib/auth.js';
import { openDb } from '../src/lib/db.js';
import { browsers } from '../src/services/browser.js';
import { androidDevices } from '../src/services/android/devices.js';
import { mirrorHub } from '../src/services/android/mirror.js';
import { attachWebSockets, closeSignedOut, SIGNED_OUT_CODE } from '../src/ws.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Signed out means signed out: a socket is checked only when it opens, so the server remembers
// each socket's login and closes it (4401 "Signed out") once that login ends: at once after a sign-out or a password
// change, and at the 30 s check when it ran out (a day with no request) or was removed some other way.
// Nothing here starts tmux, Chromium, adb or scrcpy: those sockets are held open by stand-ins (startServer).

/** Just enough of a ws socket for closeSignedOut. */
class FakeSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  closedWith: [number, string] | null = null;
  close(code: number, reason: string) { this.closedWith = [code, reason]; this.readyState = WebSocket.CLOSING; }
  terminate() { this.readyState = WebSocket.CLOSED; }
}
const asWs = (s: FakeSocket) => s as unknown as WebSocket;
const SIGNED_OUT_CLOSE = { code: 4401, reason: 'Signed out' };

/** `p`, or a failure after `ms`: nothing here may pass by waiting for a later check. */
const within = <T>(ms: number, p: Promise<T>, what: string) =>
  Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what}: not within ${ms} ms`)), ms).unref())]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => unknown, what: string, ms = 5000) {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`${what}: not within ${ms} ms`); await sleep(10); }
}
const expiresOf = (db: TestCtx['ctx']['db'], id: string) =>
  (db.prepare('SELECT expires FROM auth_sessions WHERE id = ?').get(id) as { expires: number } | undefined)?.expires;

describe('closeSignedOut', () => {
  const db = openDb(':memory:');
  const auth = new Auth(db);

  it('closes, with 4401 "Signed out", exactly the open sockets whose login has ended', () => {
    expect(SIGNED_OUT_CODE).toBe(4401);
    const now = Date.now();
    const valid = auth.createSession(now);
    const out = auth.createSession(now);
    auth.destroySession(out.id);
    const ranOut = auth.createSession(now - SESSION_TTL_MS - 1000); // a day and a second without a request
    const s = { valid: new FakeSocket(), out: new FakeSocket(), ranOut: new FakeSocket(), none: new FakeSocket(), closing: new FakeSocket() };
    const loginOf = new WeakMap<WebSocket, string>([
      [asWs(s.valid), valid.id], [asWs(s.out), out.id], [asWs(s.ranOut), ranOut.id], [asWs(s.closing), out.id],
    ]);
    s.closing.readyState = WebSocket.CLOSING; // already on its way out: left to finish
    expect(closeSignedOut(Object.values(s).map(asWs), loginOf, auth, now)).toBe(3);
    expect(s.valid.closedWith).toBeNull();
    expect(s.out.closedWith).toEqual([4401, 'Signed out']);
    expect(s.ranOut.closedWith).toEqual([4401, 'Signed out']);
    expect(s.none.closedWith).toEqual([4401, 'Signed out']); // no login on record: never kept open
    expect(s.closing.closedWith).toBeNull();
  });

  it('drops whatever a closed socket still sends', () => {
    const out = auth.createSession();
    auth.destroySession(out.id);
    const s = new FakeSocket();
    const got: unknown[] = [];
    s.on('message', (m) => got.push(m));
    closeSignedOut([asWs(s)], new WeakMap([[asWs(s), out.id]]), auth);
    s.emit('message', Buffer.from('0rm -rf ~\r'), false);
    expect(got).toEqual([]);
  });

  it('looks each login up once, and never slides it (a socket cannot send the renewed cookie back)', () => {
    const now = Date.now();
    const a = auth.createSession(now - RENEW_STEP_MS - 1000); // old enough that a request would slide it
    const before = expiresOf(db, a.id);
    const look = vi.spyOn(auth, 'getSession');
    const socks = [new FakeSocket(), new FakeSocket(), new FakeSocket()];
    expect(closeSignedOut(socks.map(asWs), new WeakMap(socks.map((s) => [asWs(s), a.id] as const)), auth, now)).toBe(0);
    expect(look).toHaveBeenCalledTimes(1);
    expect(look).toHaveBeenCalledWith(a.id, now, false);
    expect(expiresOf(db, a.id)).toBe(before);
    look.mockRestore();
  });
});

describe('Auth.onLoginsChanged', () => {
  it('is told on loginsChanged(), stops when asked, and one that throws never fails the sign-out', () => {
    const auth = new Auth(openDb(':memory:'));
    const calls: string[] = [];
    const stopA = auth.onLoginsChanged(() => calls.push('a'));
    auth.onLoginsChanged(() => { throw new Error('boom'); });
    auth.onLoginsChanged(() => calls.push('c'));
    expect(() => auth.loginsChanged()).not.toThrow();
    expect(calls).toEqual(['a', 'c']);
    stopA();
    auth.loginsChanged();
    expect(calls).toEqual(['a', 'c', 'c']);
  });
});

// ---- the real server: every kind of socket, real sign-outs ----

/** The Browser window's messages reach this stand-in instead of Chromium. */
const fromBrowser: string[] = [];
let attach: MockInstance<typeof browsers.attach>;
beforeAll(() => { attach = vi.spyOn(browsers, 'attach').mockImplementation(async (ws) => { ws.on('message', (m) => fromBrowser.push(String(m))); }); });
afterAll(() => attach.mockRestore());
// Android tools on, as at home: the Logcat and live-screen sockets open only while its switch is on.
beforeAll(() => { setFeatureOnForTests((id) => (id === 'android-tools' ? true : undefined)); });
afterAll(() => { setFeatureOnForTests(null); });

interface Server { t: TestCtx; app: Awaited<ReturnType<typeof buildApp>>; port: number }
/** CodeWorks with its sockets. A terminal waits on tmux, and Logcat and the live screen on the phone list, forever: so
 *  they stay open without tmux, adb or scrcpy ever running. `checkMs`: how often the timed login check runs. */
async function startServer(checkMs: number): Promise<Server> {
  const t = makeCtx([]);
  t.ctx.tmux.has = () => new Promise<boolean>(() => undefined);
  androidDevices(t.ctx).find = () => new Promise<null>(() => undefined);
  mirrorHub(t.ctx, () => Promise.reject(new Error('no phones in tests')));
  const app = await buildApp(t.ctx);
  process.env.CODEWORKS_LOGIN_CHECK_MS = String(checkMs);
  attachWebSockets(app, t.ctx);
  delete process.env.CODEWORKS_LOGIN_CHECK_MS;
  await app.listen({ host: '127.0.0.1', port: 0 });
  return { t, app, port: (app.server.address() as AddressInfo).port };
}

const TERM = '/ws/term?id=cw-demo-1&cols=80&rows=24';
const LOGCAT = '/ws/logcat?serial=DEMO1234';
const MIRROR = '/ws/mirror?serial=DEMO1234';
const KINDS = ['/ws', TERM, '/ws/browser?session=s1&win=w1', LOGCAT, MIRROR];

interface Win { ws: WebSocket; closed: Promise<{ code: number; reason: string }> }
/** A socket opened as a signed-in device opens it (its login cookie, CodeWorks' own origin), once it is open. */
async function openWin(s: Server, sid: string, p: string): Promise<Win> {
  const ws = new WebSocket(`ws://127.0.0.1:${s.port}${p}`, { headers: { cookie: `cw_sid=${sid}`, origin: `http://127.0.0.1:${s.port}` } });
  const closed = new Promise<{ code: number; reason: string }>((r) => ws.once('close', (code, reason) => r({ code, reason: reason.toString() })));
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.on('error', () => undefined);
  return { ws, closed };
}
/** What the server answers a new socket with this login: 101 when it opens, else the HTTP status. */
const tryOpen = (s: Server, sid: string, p: string) => new Promise<number>((resolve) => {
  const ws = new WebSocket(`ws://127.0.0.1:${s.port}${p}`, { headers: { cookie: `cw_sid=${sid}`, origin: `http://127.0.0.1:${s.port}` } });
  ws.on('unexpected-response', (_req, res) => { resolve(res.statusCode ?? 0); res.resume(); });
  ws.on('open', () => { resolve(101); ws.close(); });
  ws.on('error', () => undefined);
});
const signOut = (s: Server, login: { id: string; csrf: string }) =>
  s.app.inject({ method: 'POST', url: '/api/logout', headers: { cookie: `cw_sid=${login.id}`, 'x-csrf-token': login.csrf } });

/** A WebSocket client written by hand, so it can keep sending after the server's close (a browser never would). */
async function rawClient(s: Server, sid: string, p: string) {
  const sock = net.connect(s.port, '127.0.0.1');
  sock.on('error', () => undefined);
  let buf = Buffer.alloc(0);
  let upgraded = false;
  let onUpgrade: (status: string) => void = () => undefined;
  let onClose: (c: { code: number; reason: string }) => void = () => undefined;
  const status = new Promise<string>((r) => { onUpgrade = r; });
  const closeFrame = new Promise<{ code: number; reason: string }>((r) => { onClose = r; });
  const ended = new Promise<void>((r) => sock.once('close', () => r()));
  sock.on('data', (b: Buffer) => {
    buf = Buffer.concat([buf, b]);
    if (!upgraded) {
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      upgraded = true;
      onUpgrade(buf.subarray(0, buf.indexOf('\r\n')).toString('latin1'));
      buf = buf.subarray(end + 4);
    }
    // Frames from the server are unmasked; the ones in this test are short (one length byte).
    while (buf.length >= 2 && buf.length >= 2 + (buf[1] & 0x7f)) {
      const len = buf[1] & 0x7f;
      const payload = buf.subarray(2, 2 + len);
      if ((buf[0] & 0x0f) === 0x8) onClose({ code: payload.readUInt16BE(0), reason: payload.subarray(2).toString() });
      buf = buf.subarray(2 + len);
    }
  });
  await new Promise<void>((r) => sock.once('connect', () => r()));
  sock.write([
    `GET ${p} HTTP/1.1`, `Host: 127.0.0.1:${s.port}`, 'Connection: Upgrade', 'Upgrade: websocket', 'Sec-WebSocket-Version: 13',
    `Sec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}`, `Origin: http://127.0.0.1:${s.port}`, `Cookie: cw_sid=${sid}`, '', '',
  ].join('\r\n'));
  /** One masked frame, as a client must send it (payload under 126 bytes). */
  const frame = (op: number, payload: Buffer) => {
    const mask = crypto.randomBytes(4);
    return Buffer.concat([Buffer.from([0x80 | op, 0x80 | payload.length]), mask, payload.map((x, i) => x ^ mask[i % 4])]);
  };
  const code1000 = Buffer.alloc(2);
  code1000.writeUInt16BE(1000);
  return {
    status, closeFrame, ended,
    send: (text: string) => sock.write(frame(0x1, Buffer.from(text))),
    answerClose: () => sock.write(frame(0x8, code1000)),
  };
}

describe('a sign-out or a password change closes that login\'s sockets at once', () => {
  let s: Server;
  beforeAll(async () => { s = await startServer(3_600_000); }); // the timed check never runs here: only the sign-out can
  afterAll(async () => { await s.app.close(); await s.t.cleanup(); });

  it('sign-out: every socket that login opened (hub, terminal, Browser, Logcat, live screen) gets 4401; another login keeps its own', async () => {
    const a = s.t.ctx.auth.createSession();
    const b = s.t.ctx.auth.createSession();
    const mine = await Promise.all(KINDS.map((p) => openWin(s, a.id, p)));
    const other = await Promise.all(KINDS.map((p) => openWin(s, b.id, p)));
    expect((await signOut(s, a)).statusCode).toBe(200);
    expect(await within(5000, Promise.all(mine.map((w) => w.closed)), 'the signed-out sockets closing')).toEqual(KINDS.map(() => SIGNED_OUT_CLOSE));
    await sleep(200);
    expect(other.map((w) => w.ws.readyState)).toEqual(KINDS.map(() => WebSocket.OPEN));
    // The ended login can't open a new one; the other still can.
    expect(await tryOpen(s, a.id, '/ws')).toBe(401);
    expect(await tryOpen(s, b.id, '/ws')).toBe(101);
    for (const w of other) w.ws.close();
  });

  it('password change: every login\'s sockets close, the changing device\'s too', async () => {
    const a = s.t.ctx.auth.createSession();
    const b = s.t.ctx.auth.createSession();
    const wins = await Promise.all([openWin(s, a.id, '/ws'), openWin(s, a.id, TERM), openWin(s, b.id, '/ws'), openWin(s, b.id, LOGCAT)]);
    // The real change also rewrites the password files, which tests never do (every test file shares one data folder):
    // this one ends every login, as it does.
    const verify = vi.spyOn(s.t.ctx.auth, 'verify').mockResolvedValue(true);
    const change = vi.spyOn(s.t.ctx.auth, 'changePassword').mockImplementation(async () => { s.t.ctx.db.prepare('DELETE FROM auth_sessions').run(); });
    try {
      const r = await s.app.inject({
        method: 'POST', url: '/api/password', payload: { current: 'stubbed-right', next: 'twelve-chars' },
        headers: { cookie: `cw_sid=${a.id}`, 'x-csrf-token': a.csrf },
      });
      expect(r.statusCode).toBe(200);
      expect(await within(5000, Promise.all(wins.map((w) => w.closed)), 'every socket closing')).toEqual(wins.map(() => SIGNED_OUT_CLOSE));
    } finally { verify.mockRestore(); change.mockRestore(); }
  });

  it('a client that ignores the close gets nothing more through: what it still sends is dropped', async () => {
    const a = s.t.ctx.auth.createSession();
    const raw = await rawClient(s, a.id, '/ws/browser?session=s3&win=w3');
    expect(await within(5000, raw.status, 'the upgrade')).toMatch(/^HTTP\/1\.1 101 /);
    raw.send('{"t":"before"}');
    await until(() => fromBrowser.includes('{"t":"before"}'), 'the message before the sign-out');
    expect((await signOut(s, a)).statusCode).toBe(200);
    expect(await within(5000, raw.closeFrame, 'the close')).toEqual(SIGNED_OUT_CLOSE);
    raw.send('{"t":"after"}'); // as if the close had not come...
    raw.answerClose(); // ...then answer it: frames are read in order, so the one before has been read when the server hangs up
    await within(5000, raw.ended, 'the server hanging up');
    expect(fromBrowser).toContain('{"t":"before"}');
    expect(fromBrowser).not.toContain('{"t":"after"}');
  });
});

describe('the timed check (every 30 s) closes sockets whose login ended without a sign-out', () => {
  let s: Server;
  beforeAll(async () => { s = await startServer(50); });
  afterAll(async () => { await s.app.close(); await s.t.cleanup(); });

  it('a login that ran out (a day with no request) closes; one in use stays open, and the check never slides it', async () => {
    const out = s.t.ctx.auth.createSession();
    const kept = s.t.ctx.auth.createSession(Date.now() - RENEW_STEP_MS - 1000); // a request now would slide it
    const keptExpires = expiresOf(s.t.ctx.db, kept.id);
    const outWins = await Promise.all([openWin(s, out.id, '/ws'), openWin(s, out.id, TERM)]);
    const keptWin = await openWin(s, kept.id, '/ws');
    s.t.ctx.db.prepare('UPDATE auth_sessions SET expires = ? WHERE id = ?').run(Date.now() - 1, out.id); // its day is up
    expect(await within(5000, Promise.all(outWins.map((w) => w.closed)), 'the next check')).toEqual([SIGNED_OUT_CLOSE, SIGNED_OUT_CLOSE]);
    await sleep(250); // several more checks
    expect(keptWin.ws.readyState).toBe(WebSocket.OPEN);
    expect(expiresOf(s.t.ctx.db, kept.id)).toBe(keptExpires);
    keptWin.ws.close();
  });

  it('a login removed from the database directly (as the e2e clean-up does) closes at the next check', async () => {
    const gone = s.t.ctx.auth.createSession();
    const w = await openWin(s, gone.id, MIRROR);
    s.t.ctx.db.prepare('DELETE FROM auth_sessions WHERE id = ?').run(gone.id);
    expect(await within(5000, w.closed, 'the next check')).toEqual(SIGNED_OUT_CLOSE);
  });
});

describe('shutdown', () => {
  it('stops the timed check and the sign-out watch', async () => {
    const t = makeCtx([]);
    const app = await buildApp(t.ctx);
    const watch = t.ctx.auth.onLoginsChanged.bind(t.ctx.auth);
    let stopped = 0;
    t.ctx.auth.onLoginsChanged = (fn) => { const stop = watch(fn); return () => { stopped++; stop(); }; };
    const set = vi.spyOn(globalThis, 'setInterval');
    const cleared = vi.spyOn(globalThis, 'clearInterval');
    try {
      process.env.CODEWORKS_LOGIN_CHECK_MS = '4321';
      attachWebSockets(app, t.ctx);
      delete process.env.CODEWORKS_LOGIN_CHECK_MS;
      const i = set.mock.calls.findIndex((c) => c[1] === 4321);
      expect(i).toBeGreaterThanOrEqual(0);
      await app.close();
      expect(cleared).toHaveBeenCalledWith(set.mock.results[i].value);
      expect(stopped).toBe(1);
    } finally { set.mockRestore(); cleared.mockRestore(); }
    await t.cleanup();
  });
});
