import type { FastifyInstance } from 'fastify';
import { browsers } from './services/browser.js';
import { wheel } from './services/wheel.js';
import { consoleJobs } from './services/consoleJobs.js';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket } from 'ws';
import { ControlClient, TermSizes, type Cells } from './services/termBridge.js';
import { hasKeys, isTyping, noteTyped } from './services/typing.js';
import { loginCookie, watchLoginsMark, type Auth } from './lib/auth.js';
import type { Ctx } from './ctx.js';
import { buildTag } from './lib/build.js';
import { LogcatHub, crashRecord } from './services/android/logcat.js';
import { SERIAL_RE } from './services/android/adb.js';
import { androidDevices } from './services/android/devices.js';
import { mirrorHub } from './services/android/mirror.js';
import { errorInbox } from './services/errorInbox.js';
import { isClean } from './profile/index.js';
import { featureOn, onFeatureChange } from './features/loader.js';
import { checkDoor } from './lib/door.js';
import { setupPending } from './lib/setup.js';
import { codeUpgrade } from './services/code/proxy.js';
import { CODE_PREFIX } from './services/code/settings.js';

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const raw = part.slice(i + 1).trim();
    try { out[part.slice(0, i).trim()] = decodeURIComponent(raw); } catch { out[part.slice(0, i).trim()] = raw; } // never throw on a bad cookie
  }
  return out;
}

/** Cross-site WebSocket hijacking guard: Origin host must equal the host the browser connected to. */
export function originAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return false;
  let originHost: string;
  try { originHost = new URL(origin).host; } catch { return false; }
  // A clean server's Apache keeps the Host header (ProxyPreserveHost On) and appends to X-Forwarded-Host, whose first
  // value the client chose: there only Host counts. At home, as before.
  const host = isClean() ? String(req.headers.host ?? '').trim() : String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim();
  return originHost === host;
}

/**
 * One liveness beat: a socket that has not answered the last ping (not in `alive`; its 'pong' puts it back) is
 * terminated, the others are pinged again. A live-screen window's ping waits behind its queued video, so on a slow link
 * its pong can miss a beat while the video is still going out: while `moving` says so, it is kept, and not pinged again
 * (the last ping is still on its way). A queue that stops moving is cut off at the next beat; one held full is ended
 * by the mirror hub after its stall limit. `moving` is asked every beat for every socket: it compares with the last.
 */
export function heartbeat(clients: Iterable<WebSocket>, alive: WeakSet<WebSocket>, moving: (ws: WebSocket) => boolean): void {
  for (const c of clients) {
    const busy = moving(c);
    if (!alive.has(c)) { if (!busy) c.terminate(); continue; }
    alive.delete(c);
    try { c.ping(); } catch { c.terminate(); }
  }
}

/** Close code for a socket whose login has ended (signed out, the password changed, or a day without a request). */
export const SIGNED_OUT_CODE = 4401;

/**
 * Close code for a Terminal window opened on a session that runs on another box: the live terminal isn't available there
 * yet. Not 4404 (the session ended): the session goes on, and the Conversation window still reaches it.
 */
export const TERM_ON_BOX = 4409;

/**
 * Close every open socket whose login has ended: signed out on its device, ended by a password change, or run out after
 * a day with no request. `loginOf` holds the login each socket opened with; a socket without one
 * is closed too. Each login is looked up once per call and never slid (slide=false: a socket can't send the renewed
 * cookie back). Whatever a closed socket still sends is dropped at once: a client that ignored the close could otherwise
 * keep typing into a terminal until ws stops waiting for its answer (30 s). Returns how many sockets it closed.
 */
export function closeSignedOut(sockets: Iterable<WebSocket>, loginOf: WeakMap<WebSocket, string>, auth: Pick<Auth, 'getSession'>, now = Date.now()): number {
  const live = new Map<string, boolean>();
  let closed = 0;
  for (const ws of sockets) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    const id = loginOf.get(ws);
    if (id !== undefined) {
      let ok = live.get(id);
      if (ok === undefined) { ok = !!auth.getSession(id, now, false); live.set(id, ok); }
      if (ok) continue;
    }
    ws.removeAllListeners('message');
    try { ws.close(SIGNED_OUT_CODE, 'Signed out'); } catch { ws.terminate(); }
    closed++;
  }
  return closed;
}

export function attachWebSockets(app: FastifyInstance, ctx: Ctx) {
  const hub = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  const term = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
  const browserWs = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  const logcatWs = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  const mirrorWs = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  // Take the wheel (services/wheel.ts): the viewer's bytes to and from the screen sharing. Clipboard text can be long, hence the room.
  const wheelWs = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
  // Android tools: one `adb logcat` per phone shared by every Logcat window; crashes go to the Error inbox.
  const logcat = new LogcatHub((_serial, c) => errorInbox(ctx).record(crashRecord(c)));
  // Android tools: the Phone window's live screen, one scrcpy server per device shared by every window watching it;
  // a device leaving the list stops its stream.
  const mirror = mirrorHub(ctx);
  const onAndroid = (m: Record<string, unknown>) => {
    const devices = (m.android as { devices?: unknown } | undefined)?.devices;
    if (m.t === 'android' && Array.isArray(devices)) mirror.devices(devices);
  };
  ctx.bus.on('broadcast', onAndroid);
  // Liveness for Logcat and live-screen windows: a ping every 30 s (see heartbeat()), so a half-open link (the PC
  // asleep, the network gone) leaves at once and the last one leaving ends adb logcat (or, 10 s later, the screen server).
  const logcatAlive = new WeakSet<WebSocket>();
  // A wheel viewer on a slow link: its pong waits behind queued screen data. While that queue is shrinking the link is alive.
  const wheelQueued = new WeakMap<WebSocket, number>();
  const wheelDraining = (c: WebSocket) => { const b = c.bufferedAmount, prev = wheelQueued.get(c); wheelQueued.set(c, b); return b > 0 && prev !== undefined && b < prev; };
  const logcatBeat = setInterval(() => {
    heartbeat([...logcatWs.clients, ...mirrorWs.clients, ...wheelWs.clients], logcatAlive, (c) => (mirrorWs.clients.has(c) && mirror.moving(c)) || (wheelWs.clients.has(c) && wheelDraining(c)));
  }, Number(process.env.CODEWORKS_LOGCAT_PING_MS) || 30_000); // tests shorten it
  logcatBeat.unref();

  // A socket's login is checked only when it opens, so each socket remembers its login (handleUpgrade), and the sockets
  // whose login has ended are closed every 30 s and at once when a sign-out or a password change ends logins
  // (Auth.loginsChanged). The app sees its hub socket close, asks /api/me (web/src/lib/ws.ts) and puts the sign-in up.
  const loginOf = new WeakMap<WebSocket, string>();
  const checkLogins = () => {
    try { closeSignedOut([hub, term, browserWs, logcatWs, mirrorWs, wheelWs].flatMap((w) => [...w.clients]), loginOf, ctx.auth); }
    catch (err) { ctx.health.lastError = { message: `login check: ${(err as Error).message}`, at: Date.now() }; }
  };
  const loginCheck = setInterval(checkLogins, Number(process.env.CODEWORKS_LOGIN_CHECK_MS) || 30_000); // tests change it
  loginCheck.unref();
  const stopLoginWatch = ctx.auth.onLoginsChanged(checkLogins);
  // Clean edition: logins the setup command ended (a new temporary password) close within 2 s too (watchLoginsMark).
  const stopMarkWatch = isClean() ? watchLoginsMark(ctx.auth) : () => {};
  // Android tools turned off (Settings › Features): the open Logcat and live-screen sockets end at once, with what they run.
  const stopAndroidWatch = onFeatureChange((id, on) => {
    if (id !== 'android-tools' || on) return;
    try { logcat.stopAll(); } catch { /* ended anyway */ }
    void mirror.stopAll().catch(() => undefined);
    for (const w of [logcatWs, mirrorWs]) for (const c of w.clients) c.terminate();
  });

  // Shutting down (every restart and deploy): end the live sockets first. These servers sit beside Fastify, so
  // app.close() would otherwise wait on the open windows forever, until systemd gave up after 15 s and killed it.
  app.addHook('preClose', async () => {
    clearInterval(loginCheck);
    stopLoginWatch();
    stopMarkWatch();
    stopAndroidWatch();
    clearInterval(logcatBeat);
    logcat.stopAll();
    ctx.bus.off('broadcast', onAndroid);
    // The screen servers: sockets closed, adb shell ended, forwards removed (bounded: shutdown never hangs on a phone).
    await Promise.race([mirror.stopAll(), new Promise((r) => setTimeout(r, 4000).unref())]);
    // The wheel's screen sharing and plain Chrome end with the service: nothing is left running.
    await Promise.race([wheel.shutdown(), new Promise((r) => setTimeout(r, 8000).unref())]);
    for (const w of [hub, term, browserWs, logcatWs, mirrorWs, wheelWs]) {
      for (const c of w.clients) c.terminate();
      w.close();
    }
  });

  app.server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    // Nothing in here may throw: an exception in an 'upgrade' listener takes the whole service down.
    socket.on('error', () => socket.destroy());
    const deny = (code: number, msg: string) => {
      try { socket.write(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); } catch { /* gone */ }
      socket.destroy();
    };
    if (isClean()) {
      // A clean server: through the door first (lib/door.ts), as for every other request (app.ts), and no live connection
      // at all until setup is finished (lib/setup.ts).
      void checkDoor(req, 'app').then((r) => {
        if (!r.ok) return deny(r.code, r.code === 401 ? 'Unauthorized' : r.code === 403 ? 'Forbidden' : 'Service Unavailable');
        if (setupPending(() => ctx.auth.hasPassword())) return deny(403, 'Forbidden');
        try { handleUpgrade(req, socket, head, deny); } catch { deny(400, 'Bad Request'); }
      }).catch(() => deny(500, 'Internal Server Error'));
      return;
    }
    try { handleUpgrade(req, socket, head, deny); } catch { deny(400, 'Bad Request'); }
  });

  const handleUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer, deny: (code: number, msg: string) => void) => {
    let url: URL;
    try { url = new URL(req.url ?? '/', 'http://localhost'); } catch { return deny(400, 'Bad Request'); }
    const sess = ctx.auth.getSession(parseCookies(req.headers.cookie)[loginCookie()], Date.now(), false);
    if (!sess) return deny(401, 'Unauthorized');
    if (!originAllowed(req)) return deny(403, 'Forbidden');
    // Every socket remembers the login it opened with, so it is closed when that login ends (checkLogins).
    const login = sess.id;
    // The Code window's code-server (services/code/proxy.ts): its own path checks, then a tunnel cut when this login ends.
    if (url.pathname === CODE_PREFIX || url.pathname.startsWith(`${CODE_PREFIX}/`)) return codeUpgrade(ctx, req, socket, head, login, deny);
    const accept = (server: WebSocketServer, then: (ws: WebSocket) => void) =>
      server.handleUpgrade(req, socket, head, (ws) => { loginOf.set(ws, login); then(ws); });
    if (url.pathname === '/ws') accept(hub, (ws) => hub.emit('connection', ws, req));
    else if (url.pathname === '/ws/term') accept(term, (ws) => term.emit('connection', ws, req, url));
    else if (url.pathname === '/ws/browser') {
      // One server-side browser tab per worksheet window: key = <session id>:<window id>.
      const key = `${url.searchParams.get('session') ?? ''}:${url.searchParams.get('win') ?? ''}`;
      if (!/^[\w-]{1,64}:[\w-]{1,64}$/.test(key)) return deny(400, 'Bad Request');
      accept(browserWs, (ws) => void browsers.attach(ws, key).catch(() => { try { ws.close(4500, 'Browser failed to start'); } catch { /* gone */ } }));
    }
    else if (url.pathname === '/ws/wheel') {
      // The Dev Console's view of the plain Chrome the user drives: only for the (project, job) that holds the wheel right now. Job
      // numbers repeat from project to project, so the project is named too and resolved as every console route resolves it.
      const job = url.searchParams.get('job') ?? '';
      if (!/^k\d{1,6}$/.test(job)) return deny(400, 'Bad Request');
      let project: string;
      try { project = consoleJobs(ctx).projectPath(url.searchParams.get('project')); } catch { return deny(400, 'Bad Request'); }
      accept(wheelWs, (ws) => {
        logcatAlive.add(ws);
        ws.on('pong', () => logcatAlive.add(ws));
        ws.on('error', () => ws.terminate());
        if (!wheel.attach(ws, project, job)) { try { ws.close(4404, 'Nobody has the wheel for this job'); } catch { /* gone */ } }
      });
    }
    // The Android tools (Logcat, the live screen) only while their switch is on (features/android-tools).
    else if (!featureOn('android-tools') && (url.pathname === '/ws/logcat' || url.pathname === '/ws/mirror')) deny(404, 'Not Found');
    else if (url.pathname === '/ws/logcat') {
      const serial = url.searchParams.get('serial') ?? '';
      if (!SERIAL_RE.test(serial)) return deny(400, 'Bad Request');
      accept(logcatWs, (ws) => {
        logcatAlive.add(ws);
        ws.on('pong', () => logcatAlive.add(ws));
        // What the window says while the device list is read (its app filter) is kept and handed on.
        const early: unknown[] = [];
        const keep = (m: unknown) => { if (early.length < 20) early.push(m); };
        ws.on('message', keep);
        ws.on('error', () => ws.terminate());
        // Only a phone adb lists as online right now.
        void androidDevices(ctx).find(serial).then((d) => {
          ws.off('message', keep);
          if (ws.readyState !== WebSocket.OPEN) return;
          // Android tools may have been switched off while the device list was read: no adb logcat starts then.
          if (!featureOn('android-tools')) { ws.close(4404, 'Android tools is turned off'); return; }
          if (!d || d.state !== 'device') { ws.close(4404, 'That phone is not connected'); return; }
          logcat.attach(ws, serial);
          for (const m of early) ws.emit('message', m, false);
        }).catch(() => { try { ws.close(4500, 'logcat failed to start'); } catch { /* gone */ } });
      });
    }
    else if (url.pathname === '/ws/mirror') {
      const serial = url.searchParams.get('serial') ?? '';
      if (!SERIAL_RE.test(serial)) return deny(400, 'Bad Request');
      accept(mirrorWs, (ws) => {
        logcatAlive.add(ws);
        ws.on('pong', () => logcatAlive.add(ws));
        ws.on('error', () => ws.terminate());
        // Only a device adb lists as online right now.
        void androidDevices(ctx).find(serial).then((d) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          if (!featureOn('android-tools')) { ws.close(4404, 'Android tools is turned off'); return; }
          if (!d || d.state !== 'device') {
            ws.send(JSON.stringify({ t: 'error', message: 'That phone is not connected.' }));
            ws.close(4404, 'That phone is not connected');
            return;
          }
          mirror.attach(ws, serial);
        }).catch(() => { try { ws.close(4500, 'The live screen failed to start'); } catch { /* gone */ } });
      });
    }
    else deny(404, 'Not Found');
  };

  // ---- event hub ----
  const send = (ws: WebSocket, msg: unknown) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); };
  hub.on('connection', (ws: WebSocket) => {
    ws.on('error', () => ws.terminate());
    ctx.health.wsClients = hub.clients.size;
    send(ws, { t: 'hello', sessions: ctx.sessions.list(), health: ctx.health, ...ctx.snapshot, build: buildTag() });
    ws.on('message', (raw) => {
      try {
        const m = JSON.parse(String(raw));
        if (m.t === 'ping') send(ws, { t: 'pong', at: Date.now() });
      } catch { /* ignore */ }
    });
    ws.on('close', () => { ctx.health.wsClients = hub.clients.size; });
  });
  // Web-only rebuild (no restart): re-announce the build tag so open apps offer a reload.
  let lastTag = buildTag();
  setInterval(() => { const t = buildTag(); if (t !== lastTag) { lastTag = t; fanout({ t: 'build', build: t }); } }, 15_000).unref();
  const fanout = (msg: unknown) => { const s = JSON.stringify(msg); for (const c of hub.clients) if (c.readyState === WebSocket.OPEN) c.send(s); };
  ctx.bus.on('event', (e) => fanout({ t: 'event', e }));
  ctx.bus.on('broadcast', (m) => fanout(m));

  // ---- terminals: one tmux control-mode client per socket (services/termBridge.ts) ----
  // One terminal per session is in charge of its size, and only real use takes charge (TermSizes).
  const sizes = new TermSizes(
    (id, c, r) => ctx.tmux.tmux(['resize-window', '-t', `=${id}:`, '-x', String(c), '-y', String(r)]),
    async (id) => {
      const m = /^(\d+) (\d+)$/.exec((await ctx.tmux.tmux(['display-message', '-p', '-t', `=${id}:`, '#{window_width} #{window_height}'])).trim());
      return m ? { cols: Number(m[1]), rows: Number(m[2]) } : null;
    },
  );
  ctx.termSizes = sizes;
  term.on('connection', async (ws: WebSocket, _req: IncomingMessage, url: URL) => {
    const id = url.searchParams.get('id') ?? '';
    const cols = clamp(Number(url.searchParams.get('cols')) || 120, 20, 500);
    const rows = clamp(Number(url.searchParams.get('rows')) || 30, 5, 200);
    // The browser tab the terminal is in (a reload or a remount keeps it), whether it was in charge before, and whether
    // the owner used it while its socket was down (a claim).
    const tab = /^[\w-]{1,64}$/.test(url.searchParams.get('tab') ?? '') ? url.searchParams.get('tab')! : '';
    const lead = url.searchParams.get('lead') === '1';
    const claim = url.searchParams.get('claim') === '1';
    ws.on('error', () => ws.terminate());
    // A session on another box: the live terminal attaches to this server's tmux only, for now. Said plainly, and closed with its own code: never 4404, which tells the browser the session ended, and
    // nothing is asked of the box (a box that doesn't answer says nothing about whether its session still runs).
    const box = /^cw-[a-z0-9_-]+$/i.test(id) ? ctx.sessions.hostOf(id) : undefined;
    if (box) {
      ws.send(`o\r\n\x1b[33mThe live Terminal window isn't available yet for sessions on other boxes (this one runs on ${/^[a-z][a-z0-9-]{0,15}$/.test(box) ? box : 'another box'}).\r\nSend messages and answer Claude's questions in the Conversation window.\x1b[0m\r\n`);
      ws.close(TERM_ON_BOX, 'not available for sessions on other boxes yet');
      return;
    }
    if (!/^cw-[a-z0-9_-]+$/i.test(id) || !(await ctx.tmux.has(id))) {
      ws.send('o\r\n\x1b[31mThat session no longer exists.\x1b[0m\r\n');
      ws.close(4404, 'no such session');
      return;
    }
    // The browser may have gone away during the await above: don't spawn a tmux client nobody will close.
    if (ws.readyState !== WebSocket.OPEN) return;
    ctx.health.termClients++;
    // Batch output every 8ms. Frames are typed: 'o' output, 'c' JSON control: {t:'size'} tmux's size, {t:'charge'}
    // whether this terminal is the one in charge of it.
    let buf = '';
    let timer: NodeJS.Timeout | null = null;
    const flush = () => {
      timer = null;
      if (buf && ws.readyState === WebSocket.OPEN) ws.send('o' + buf);
      buf = '';
    };
    const client = new ControlClient(id, {
      data: (text) => { buf += text; if (!timer) timer = setTimeout(flush, 8); },
      size: (c, r) => { flush(); if (ws.readyState === WebSocket.OPEN) ws.send('c' + JSON.stringify({ t: 'size', cols: c, rows: r })); },
      exit: (reason) => {
        flush();
        // 4404 tells the browser to stop reconnecting: only when the tmux session is really gone, not on a mere detach.
        void ctx.tmux.has(id).then((alive) => { if (ws.readyState === WebSocket.OPEN) ws.close(alive ? 4000 : 4404, reason.slice(0, 100)); });
      },
    });
    const viewer = { charge: (mine: boolean) => { flush(); if (ws.readyState === WebSocket.OPEN) ws.send('c' + JSON.stringify({ t: 'charge', mine })); } };
    ws.on('close', () => {
      ctx.health.termClients = Math.max(0, ctx.health.termClients - 1);
      if (timer) clearTimeout(timer);
      sizes.leave(id, viewer);
      client.close();
    });

    // '0' input; '1' {cols, rows} what fits this terminal's window now, with claim: true when the owner is using it.
    ws.on('message', (raw) => {
      const s = String(raw);
      if (s[0] === '0') { const keys = s.slice(1); if (isTyping(keys)) noteTyped(id, Date.now(), { auto: !hasKeys(keys) }); client.input(keys); } // a click alone holds Up next, but isn't typing (typing.ts hasKeys)
      else if (s[0] === '1') {
        let m: { cols?: unknown; rows?: unknown; claim?: unknown };
        try { m = JSON.parse(s.slice(1)); } catch { return; }
        const c = Number(m?.cols), r = Number(m?.rows);
        if (!Number.isFinite(c) || !Number.isFinite(r)) return;
        const size: Cells = { cols: clamp(c, 20, 500), rows: clamp(r, 5, 200) };
        if (m.claim === true) sizes.claim(id, viewer, size);
        else sizes.fit(id, viewer, size);
      }
    });
    // Sized first when it takes charge, then seeded at the session's size.
    void sizes.join(id, viewer, { size: { cols, rows }, tab, lead, claim })
      .then(() => (ws.readyState === WebSocket.OPEN ? client.start(cols, rows) : undefined))
      .catch((err) => {
        ctx.health.lastError = { message: `terminal ${id}: ${(err as Error).message}`, at: Date.now() };
        if (ws.readyState === WebSocket.OPEN) ws.close(4000, 'attach failed');
      });
  });
}

function clamp(n: number, lo: number, hi: number) { return Math.max(lo, Math.min(hi, Math.floor(n))); }
