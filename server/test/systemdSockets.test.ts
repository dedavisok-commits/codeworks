import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LISTEN_FDS_START, appListenOptions, previewListenFd, takeListenFds } from '../src/lib/systemdSockets.js';
import { IN_CLEAN_SOURCE } from './edition.js';

// Socket activation: systemd holds 127.0.0.1:7600 and 7602 and hands them to CodeWorks, which
// must take them as sd_listen_fds(3) does, listen on them as it would on its own, and never pass them on to a child.

describe('takeListenFds', () => {
  it('takes the sockets passed to this process by name, from fd 3, and removes the variables', () => {
    const env: NodeJS.ProcessEnv = { LISTEN_PID: '4242', LISTEN_FDS: '2', LISTEN_FDNAMES: 'app:preview', LISTEN_PIDFDID: '77', HOME: '/home/owner' };
    const fds = takeListenFds(env, 4242);
    expect(Object.fromEntries(fds)).toEqual({ app: LISTEN_FDS_START, preview: LISTEN_FDS_START + 1 });
    expect(env).toEqual({ HOME: '/home/owner' }); // no child believes it was given sockets
  });
  it('sockets meant for another process (a parent that started this one) are not taken, and the variables still go', () => {
    const env: NodeJS.ProcessEnv = { LISTEN_PID: '4241', LISTEN_FDS: '2', LISTEN_FDNAMES: 'app:preview' };
    expect(takeListenFds(env, 4242).size).toBe(0);
    expect(env).toEqual({});
  });
  it('nothing passed (tests, e2e, a copy started by hand): nothing taken', () => {
    expect(takeListenFds({}, 4242).size).toBe(0);
  });
  it('a count that is not a positive number takes nothing', () => {
    for (const LISTEN_FDS of ['0', '-1', 'two', '', '2x']) expect(takeListenFds({ LISTEN_PID: '1', LISTEN_FDS }, 1).size, LISTEN_FDS).toBe(0);
  });
  it('without names a socket is "unknown", as sd_listen_fds_with_names(3) calls it', () => {
    expect(Object.fromEntries(takeListenFds({ LISTEN_PID: '1', LISTEN_FDS: '1' }, 1))).toEqual({ unknown: 3 });
  });
  it('names that do not match the sockets are a broken unit: refused out loud', () => {
    expect(() => takeListenFds({ LISTEN_PID: '1', LISTEN_FDS: '2', LISTEN_FDNAMES: 'app' }, 1)).toThrow(/2 sockets but 1 names/);
  });
});

describe('where CodeWorks listens (index.ts, plugins.ts)', () => {
  it("on the sockets systemd passed, the host still given so Fastify binds no [::1] beside systemd's socket", () => {
    const sockets = new Map([['preview', 3], ['app', 4]]); // names decide, not order
    expect(appListenOptions(sockets, '127.0.0.1', 7600)).toEqual({ fd: 4, host: '127.0.0.1' });
    expect(previewListenFd(sockets)).toBe(3);
  });
  it('started any other way (tests, e2e, a copy by hand): on its own host and port, as before', () => {
    expect(appListenOptions(new Map(), '127.0.0.1', 7600)).toEqual({ host: '127.0.0.1', port: 7600 });
    expect(previewListenFd(new Map())).toBeUndefined();
    // A socket by another name is not one of CodeWorks' ports.
    expect(appListenOptions(new Map([['unknown', 3]]), '127.0.0.1', 7600)).toEqual({ host: '127.0.0.1', port: 7600 });
    expect(previewListenFd(new Map([['unknown', 3]]))).toBeUndefined();
  });
  it('index.ts and plugins.ts listen through them', () => {
    // Read, not run: index.ts starts the whole server. Under the socket units a server that binds 7600 or 7602 itself
    // finds systemd there and fails to start, every 2 s, so dropping either call must fail a test.
    const src = (file: string) => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', file), 'utf8');
    expect(src('index.ts')).toContain('await app.listen(appListenOptions(systemdSockets, HOST, PORT));');
    expect(src('plugins.ts')).toContain('startPreviewProxy(ctx, { fd: previewListenFd(systemdSockets) })');
  });
});

const SSA = '/usr/bin/systemd-socket-activate';
const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = path.join('test', 'fixtures', 'listenFdsChild.ts');

const freePort = () => new Promise<number>((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => resolve(port)); });
});
const get = (port: number, p: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p, agent: false }, (r) => {
    let body = '';
    r.setEncoding('utf8').on('data', (d) => { body += d; }).on('end', () => resolve({ status: r.statusCode ?? 0, body }));
  }).on('error', reject);
});

/**
 * Run `argv` under systemd-socket-activate with two sockets named app and preview; resolves once both listen. The program
 * gets only the few variables systemd-socket-activate passes on (HOME, PATH, LISTEN_*), so it is handed a data folder of
 * its own, removed when it exits: without CODEWORKS_DATA_DIR, CodeWorks' config would read the real ~/.codeworks.
 */
async function activate(argv: string[]) {
  const [appPort, previewPort] = [await freePort(), await freePort()];
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-listenfds-data-'));
  const child = spawn(SSA, ['-l', `127.0.0.1:${appPort}`, '-l', `127.0.0.1:${previewPort}`, '--fdname=app:preview', `--setenv=CODEWORKS_DATA_DIR=${data}`, ...argv],
    { cwd: SERVER_DIR, stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = new Promise<number | null>((r) => child.once('exit', (code) => { fs.rmSync(data, { recursive: true, force: true }); r(code); }));
  let err = '';
  await Promise.race([
    new Promise<void>((resolve) => child.stderr.setEncoding('utf8').on('data', (d: string) => { err += d; if (/as 4\./.test(err)) resolve(); })),
    exited.then((code) => { throw new Error(`systemd-socket-activate exited (${code}): ${err}`); }),
  ]);
  return { child, exited, appPort, previewPort, data, stderr: () => err };
}

// systemd-socket-activate (part of systemd) passes sockets exactly as a socket unit does: listening sockets on fds 3, 4, …
// without close-on-exec, LISTEN_PID/LISTEN_FDS/LISTEN_FDNAMES, then exec. Like an idle socket unit it starts the program on
// the first connection, so that request waits in the socket's queue and is answered by the process it started.
describe.skipIf(!fs.existsSync(SSA))('a process started with sockets from systemd', () => {
  it('a program that does not mark them close-on-exec hands both to its children (what Node prevents, below)', async () => {
    const { child, exited, appPort } = await activate(['/bin/sh', '-c', 'echo "$(readlink /proc/$$/fd/3) $(readlink /proc/$$/fd/4)"; sleep 5 & echo "$(readlink /proc/$!/fd/3) $(readlink /proc/$!/fd/4)"; kill $!']);
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => { out += d; });
    const knock = net.connect(appPort, '127.0.0.1').on('error', () => undefined); // starts it
    try {
      await exited;
      const [own, inChild] = out.trim().split('\n');
      expect(own).toMatch(/^socket:\[\d+\] socket:\[\d+\]$/);
      expect(inChild).toBe(own); // the shell's child holds both listening sockets
    } finally { knock.destroy(); child.kill(); }
  });

  it('CodeWorks listens on them as index.ts and the preview proxy do, answers the request that waited, and no child gets them', async () => {
    const { child, exited, appPort, previewPort, data, stderr } = await activate([process.execPath, '--import', 'tsx', FIXTURE]);
    try {
      const lines: Array<Record<string, unknown>> = [];
      let out = '';
      child.stdout.setEncoding('utf8').on('data', (d: string) => {
        out += d;
        const parts = out.split('\n');
        out = parts.pop() ?? '';
        for (const l of parts) { try { lines.push(JSON.parse(l)); } catch { /* not one of its JSON lines */ } }
      });
      const step = async (name: string) => {
        for (let i = 0; i < 300 && !lines.some((l) => l.step === name); i++) await new Promise((r) => setTimeout(r, 50));
        const l = lines.find((x) => x.step === name);
        if (!l) throw new Error(`no "${name}" from the child: ${stderr()}`);
        return l;
      };

      const health = await get(appPort, '/api/health'); // the connection that starts it, answered once it listens
      expect(health.status).toBe(200);
      expect(JSON.parse(health.body)).toEqual({ ok: true, pid: child.pid }); // the program replaced systemd-socket-activate (exec)

      const sockets = await step('sockets');
      expect(sockets.sockets).toEqual({ app: 3, preview: 4 });
      expect(sockets.env).toEqual([]);
      expect(sockets[3]).toMatch(/^socket:\[\d+\]$/);
      expect(sockets[4]).toMatch(/^socket:\[\d+\]$/);
      // Node marked both close-on-exec at startup (libuv's uv_disable_stdio_inheritance()): why no child gets them.
      expect(sockets.cloexec).toEqual([true, true]);
      expect(sockets.data).toBe(data); // its own data folder, never ~/.codeworks
      const ours = new Set([sockets[3], sockets[4]]);

      const app = await step('app');
      expect(app.address).toBe(`http://127.0.0.1:${appPort}`);
      expect(app.addresses).toEqual([{ address: '127.0.0.1', family: 'IPv4', port: appPort }]); // no [::1] of its own
      expect(app.listened).toBe(true); // onListen hooks ran
      expect(lines.some((l) => l.msg === `Server listening at http://127.0.0.1:${appPort}`)).toBe(true);

      expect((await step('preview')).address).toEqual({ address: '127.0.0.1', family: 'IPv4', port: previewPort });
      const signIn = await get(previewPort, '/');
      // home: the sign-in asks for a login; the clean source runs as the clean edition, whose door refuses every visit (503)
      // until its door settings exist, as here
      expect(signIn.status).toBe(IN_CLEAN_SOURCE ? 503 : 401);
      if (!IN_CLEAN_SOURCE) expect(signIn.body).toContain('Sign in first');

      const children = (await step('children')).children as Record<string, Record<string, string>>;
      expect(Object.keys(children)).toEqual(['spawn', 'spawnInherit', 'spawnIgnore', 'detached', 'playwright', 'execFile', 'exec', 'fork', 'sync']);
      for (const [way, fds] of Object.entries(children)) {
        expect(Object.keys(fds).length, way).toBeGreaterThanOrEqual(3);
        for (const t of Object.values(fds)) expect(ours.has(t), `${way}: ${JSON.stringify(fds)}`).toBe(false);
      }
      // The others are read just after exec, while the program may still have its libraries open: the shell is idle.
      expect(Object.keys(children.sync)).toEqual(['0', '1', '2']); // nothing past stdio

      child.stdin.write('close\n');
      await step('closed');
      expect(await exited).toBe(0);
    } finally {
      child.kill();
    }
  }, 30_000);
});
