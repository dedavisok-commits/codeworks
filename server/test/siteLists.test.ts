import { describe, it, expect, afterAll, afterEach, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {
  LocalSites, parseApache, parseSs, describeCommand, knownWebServer, whyNotListed, reachesLoopback, type VHost, type Prog,
} from '../src/services/localSites.js';
import { loadOwnCopies, projectKey } from '../src/features/own-copies/record.js';
import type { KV } from '../src/lib/db.js';

// The Preview window's Detected ports and the Browser window's site list, on fixture Apache
// configs, a fixture project list and fixture `ss` output: never this box's own sites or programs. The lists are read
// from `ss`, /proc and Apache's config only; CodeWorks never sends anything to a listening program on its own (the
// throwaway servers below count every connection to prove it).

/**
 * No connection leaves this file, except to the throwaway servers the no-send test opens (`throwaway`). The fixtures use
 * port numbers that are live on BUILDBOX (adb's 5037, rclone's sign-in page on 53682, a web app's 8000, 5173...), so a
 * request that came back into LocalSites must fail here before it reaches the programs on them, whoever runs the suite:
 * every other attempt is refused before it connects, and recorded, so one the code swallows still fails its test.
 */
const throwaway = new Set<number>();
const attempts: string[] = [];
beforeAll(() => {
  const real = net.Socket.prototype.connect;
  vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (this: net.Socket, ...args: unknown[]) {
    // net.connect and http pass [options, callback] as one array; socket.connect(options) and (port, host) as they are.
    const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
    const o = (typeof first === 'object' && first !== null ? first : { port: first, host: args[1] }) as { port?: unknown; host?: unknown; path?: unknown };
    const host = String(o.host ?? 'localhost');
    // Only 127.0.0.1 itself: "localhost" may resolve to ::1, where another program can hold the same port number.
    if (o.path === undefined && throwaway.has(Number(o.port)) && host === '127.0.0.1') return real.apply(this, args as Parameters<typeof real>);
    const to = `${host}:${String(o.port ?? o.path)}`;
    attempts.push(to);
    throw new Error(`siteLists tests: a connection to ${to} was attempted; nothing may be sent to a listening program`);
  });
});
afterAll(() => { vi.restoreAllMocks(); });
afterEach(() => { expect(attempts.splice(0), 'connections attempted').toEqual([]); });

const ROOT = '/srv/fx/www';
const PROJECTS = [
  { name: 'alpha', path: `${ROOT}/alpha` },
  { name: 'beta', path: `${ROOT}/beta` },
  { name: 'Gamma', path: `${ROOT}/Gamma` },
  { name: 'codeworks', path: `${ROOT}/codeworks` },
];
const CONF = `
<VirtualHost *:80>
  DocumentRoot ${ROOT}
  Alias /notes ${ROOT}/beta/notes
</VirtualHost>
<VirtualHost *:443>
  ServerName box.localhost
  DocumentRoot ${ROOT}/alpha/public
  Alias /beta ${ROOT}/beta/web/
  SSLEngine on
</VirtualHost>
<VirtualHost *:80>
  ServerName box.localhost
  DocumentRoot ${ROOT}/alpha/public
</VirtualHost>
<VirtualHost *:8090>
  ServerName gamma.localhost
  DocumentRoot ${ROOT}/Gamma
</VirtualHost>
<VirtualHost *:7443>
  ServerName box.localhost
  DocumentRoot ${ROOT}/codeworks/web/dist
  SSLEngine on
</VirtualHost>
<VirtualHost *:7444>
  ServerName box.localhost
</VirtualHost>
<VirtualHost *:80>
  ServerName far.example.invalid
  DocumentRoot ${ROOT}/alpha/far
</VirtualHost>
<VirtualHost *:8081>
  ProxyPass / http://127.0.0.1:9000/
</VirtualHost>`;

/** `ss -ltnpH` as this fixture box would print it. ss lists the newest of the programs sharing a port first. */
const SS = [
  'LISTEN 0 511 127.0.0.1:5173 0.0.0.0:* users:(("node",pid=101,fd=20))', // alpha's Vite
  'LISTEN 0 511 127.0.0.1:5174 0.0.0.0:* users:(("node",pid=111,fd=20))', // beta's Vite
  'LISTEN 0 2048 0.0.0.0:8000 0.0.0.0:* users:(("python3",pid=123,fd=3),("python3",pid=102,fd=3))', // Gamma's uvicorn --reload: its child, then itself
  'LISTEN 0 2048 127.0.0.1:8001 0.0.0.0:* users:(("python3",pid=112,fd=3))', // uvicorn in no project
  'LISTEN 0 5 127.0.0.1:9000 0.0.0.0:* users:(("python3",pid=103,fd=3))', // http.server in no project
  'LISTEN 0 511 127.0.0.1:3000 0.0.0.0:* users:(("next-server (v1",pid=113,fd=21))', // Gamma's Next.js server (its process title)
  'LISTEN 0 2048 127.0.0.1:8002 0.0.0.0:* users:(("gunicorn",pid=115,fd=5),("gunicorn",pid=114,fd=5))', // beta's gunicorn: a worker, then the master
  'LISTEN 0 511 127.0.0.1:3001 0.0.0.0:* users:(("node",pid=104,fd=21))', // alpha: node server.js
  'LISTEN 0 511 127.0.0.1:9005 0.0.0.0:* users:(("node",pid=116,fd=22))', // alpha: firebase login's sign-in page
  'LISTEN 0 4096 127.0.0.1:53682 0.0.0.0:* users:(("rclone",pid=117,fd=9))', // rclone authorize, started in alpha's folder
  'LISTEN 0 511 127.0.0.1:45123 0.0.0.0:* users:(("node",pid=118,fd=31))', // Claude Code (node cli.js), started in alpha's folder
  'LISTEN 0 511 127.0.0.1:9229 0.0.0.0:* users:(("node",pid=99,fd=25))', // CodeWorks itself (its inspector)
  'LISTEN 0 4 127.0.0.1:5037 0.0.0.0:* users:(("adb",pid=105,fd=7))', // adb's server
  'LISTEN 0 4 127.0.0.1:41817 0.0.0.0:* users:(("adb",pid=105,fd=12))', // a port adb forwards to a phone (the Phone window's live screen)
  'LISTEN 0 128 127.0.0.1:8554 0.0.0.0:* users:(("qemu-system-x86",pid=119,fd=60))', // an emulator's gRPC port
  'LISTEN 0 5 127.0.0.1:5560 0.0.0.0:* users:(("python3",pid=120,fd=3))', // http.server in alpha, on a port kept for the emulators
  'LISTEN 0 2048 127.0.0.1:8765 0.0.0.0:* users:(("python3",pid=121,fd=3))', // alpha: an OAuth callback server on uvicorn
  'LISTEN 0 511 127.0.0.1:4000 0.0.0.0:* users:(("ruby",pid=108,fd=8))', // alpha: ruby status.rb, not a known web server
  'LISTEN 0 511 127.0.0.1:8085 0.0.0.0:* users:(("php",pid=109,fd=4))', // root's php -S in alpha (as ss shows it when CodeWorks runs as root)
  'LISTEN 0 511 127.0.0.1:7600 0.0.0.0:* users:(("node",pid=99,fd=19))', // CodeWorks' own port
  'LISTEN 0 511 *:8090 *:*', // Apache (Gamma's site)
  'LISTEN 0 511 127.0.0.1:18789 0.0.0.0:* users:(("openclaw",pid=106,fd=9))',
  'LISTEN 0 128 100.64.0.5:9100 0.0.0.0:*',
  'LISTEN 0 128 0.0.0.0:22 0.0.0.0:*',
  'LISTEN 0 4096 0.0.0.0:8080 0.0.0.0:*', // root's program: ss shows no pid
  'LISTEN 0 511 *:80 *:*',
].join('\n');
const PROCS: Record<number, { cwd?: string; cmd: string; uid?: number }> = {
  101: { cwd: `${ROOT}/alpha/app`, cmd: `node ${ROOT}/alpha/app/node_modules/.bin/vite --port 5173` },
  111: { cwd: `${ROOT}/beta/web`, cmd: `node ${ROOT}/beta/web/node_modules/vite/bin/vite.js --port 5174` },
  102: { cwd: `${ROOT}/Gamma/api`, cmd: `/usr/bin/python3 ${ROOT}/Gamma/.venv/bin/uvicorn main:app --reload --port 8000` },
  123: { cwd: `${ROOT}/Gamma/api`, cmd: '/usr/bin/python3 -c from multiprocessing.spawn import spawn_main; spawn_main(tracker_fd=5, pipe_handle=7) --multiprocessing-fork' },
  112: { cwd: '/home/u/scratch', cmd: '/home/u/scratch/.venv/bin/python3 /home/u/scratch/.venv/bin/uvicorn api:app --port 8001' },
  103: { cwd: '/tmp/fx', cmd: 'python3 -m http.server 9000 --bind 127.0.0.1' },
  113: { cwd: `${ROOT}/Gamma/site`, cmd: 'next-server (v14.2.3)' },
  114: { cwd: `${ROOT}/beta/api`, cmd: 'gunicorn: master [app:app]' },
  115: { cwd: `${ROOT}/beta/api`, cmd: 'gunicorn: worker [app:app]' },
  104: { cwd: `${ROOT}/alpha`, cmd: 'node server.js' },
  116: { cwd: `${ROOT}/alpha`, cmd: 'node /usr/lib/node_modules/firebase-tools/lib/bin/firebase.js login' },
  117: { cwd: `${ROOT}/alpha`, cmd: 'rclone authorize drive' },
  118: { cwd: `${ROOT}/alpha`, cmd: 'node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js --permission-mode default' },
  99: { cwd: `${ROOT}/codeworks`, cmd: '/usr/bin/node --inspect=127.0.0.1:9229 server/dist/index.js' },
  105: { cwd: '/home/u', cmd: 'adb -L tcp:5037 fork-server server --reply-fd 4' },
  119: { cwd: '/home/u', cmd: '/opt/android/sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64 -netdelay none -netspeed full -avd cw-test -grpc 8554' },
  120: { cwd: `${ROOT}/alpha/app`, cmd: 'python3 -m http.server 5560' },
  121: { cwd: `${ROOT}/alpha/auth`, cmd: `/usr/bin/python3 ${ROOT}/alpha/.venv/bin/uvicorn oauth_callback:app --port 8765` },
  108: { cwd: `${ROOT}/alpha`, cmd: 'ruby status.rb' },
  109: { cwd: `${ROOT}/alpha`, cmd: 'php -S 127.0.0.1:8085', uid: 0 },
  106: { cwd: '/home/u', cmd: 'openclaw gateway' },
};
/** The session's own project in most tests. */
const OWN = `${ROOT}/alpha`;

/** The fixture box's own user (CodeWorks runs as the owner), CodeWorks' own pid, and this boot's id. */
const ME = 1000;
const CODEWORKS_PID = 99;
const BOOT = 'boot-1';

function fixture(over: {
  conf?: () => string; labels?: () => Record<string, string>; ss?: () => string; procs?: Record<number, { cwd?: string; cmd: string; uid?: number }>;
  projects?: Array<{ name: string; path: string }>; bootId?: () => string;
} = {}) {
  return new LocalSites({
    labels: over.labels ?? (() => ({})),
    projects: () => over.projects ?? PROJECTS,
    ss: async () => (over.ss ?? (() => SS))(),
    apache: () => parseApache([{ file: 'fixture.conf', text: (over.conf ?? (() => CONF))() }]),
    proc: (pid) => { const p = (over.procs ?? PROCS)[pid]; return p ? { uid: ME, ...p } : { cmd: '' }; },
    uid: () => ME,
    self: () => CODEWORKS_PID,
    bootId: over.bootId ?? (() => BOOT),
    isLocal: async (h) => h === 'localhost' || h.endsWith('.localhost'),
    lanIp: () => '192.0.2.10',
  });
}
/** A recognised web server's detail (webPorts): what it is, where it runs from, and its command line. */
const RECOGNISED = (what: string, cwd: string, cmd: string) => `${what} run from ${cwd}; recognised from its command line, nothing is sent to it until you open it · ${cmd}`;
const NOT_WEB = "not listed: CodeWorks doesn't recognise its program as a web server";

describe("Preview's list: read from ss, /proc and Apache's config, nothing is ever sent", () => {
  /** Throwaway servers on 127.0.0.1 that count every connection made to them (the guard above lets those through). */
  const servers: net.Server[] = [];
  afterAll(async () => {
    await Promise.all(servers.map((s) => new Promise((r) => s.close(() => r(undefined)))));
    throwaway.clear(); // closed: their numbers may be anyone's now
  });
  const counting = () => new Promise<{ port: number; connections: () => number }>((resolve) => {
    let n = 0;
    const s = net.createServer((sock) => { n++; sock.destroy(); });
    servers.push(s);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      throwaway.add(port);
      resolve({ port, connections: () => n });
    });
  });

  it('a recognised web server in the session\'s own project is listed, and no list ever connects to it', async () => {
    // A Streamlit app in alpha holding two ports (its page, and a one-time sign-in page it opens itself), a node
    // server.js in alpha (not recognised), an Apache site in alpha, and another user's program whose holder ss doesn't
    // show (as Docker's): real listening sockets, shown to LocalSites by a fixture `ss`. The owner names the node server's
    // port and the other user's program's in the last round.
    const [page, signIn, api, site, theirs] = [await counting(), await counting(), await counting(), await counting(), await counting()];
    const ss = [
      `LISTEN 0 128 127.0.0.1:${page.port} 0.0.0.0:* users:(("streamlit",pid=701,fd=6)) uid:1000 ino:9101 sk:1 <->`,
      `LISTEN 0 5 127.0.0.1:${signIn.port} 0.0.0.0:* users:(("streamlit",pid=701,fd=9)) uid:1000 ino:9102 sk:2 <->`,
      `LISTEN 0 511 127.0.0.1:${api.port} 0.0.0.0:* users:(("node",pid=702,fd=20)) uid:1000 ino:9103 sk:3 <->`,
      `LISTEN 0 511 *:${site.port} *:* ino:9104 sk:4 <->`,
      `LISTEN 0 4096 0.0.0.0:${theirs.port} 0.0.0.0:* ino:9105 sk:5 <->`,
    ].join('\n');
    const procs = {
      701: { cwd: `${OWN}/dash`, cmd: `${OWN}/.venv/bin/python3 ${OWN}/.venv/bin/streamlit run app.py` },
      702: { cwd: `${OWN}/api`, cmd: 'node server.js' },
    };
    let labels: Record<string, string> = {};
    const sites = fixture({
      ss: () => ss, procs, labels: () => labels,
      conf: () => `<VirtualHost *:${site.port}>\n  ServerName sites.localhost\n  DocumentRoot ${OWN}/public\n</VirtualHost>`,
    });
    for (let round = 0; round < 3; round++) {
      if (round === 2) labels = { [api.port]: 'Alpha API', [theirs.port]: 'Their dashboard' };
      for (const own of [OWN, `${ROOT}/beta`, null, undefined]) {
        await sites.webPorts(own);
        await sites.siteGroups(own);
      }
      await sites.projectPages(OWN);
      await sites.ports();
    }
    const { ports, others } = await sites.webPorts(OWN);
    await new Promise((r) => setTimeout(r, 300)); // room for a connection made without waiting for its answer
    const all = [page, signIn, api, site, theirs];
    expect(all.map((s) => s.connections())).toEqual([0, 0, 0, 0, 0]);
    // Listed all the same: both ports of the Streamlit app (nothing tells a sign-in page from the app's own page without
    // asking it, and nothing is asked: opening one is the owner's choice), the Apache site, and the ports the owner named.
    const streamlit = RECOGNISED('Streamlit app', `${OWN}/dash`, procs[701].cmd);
    const byPort = <T extends { port: number }>(l: T[]) => [...l].sort((a, b) => a.port - b.port);
    expect(ports.map((p) => [p.title, p.own, p.detail])).toEqual([
      ...byPort([
        { port: page.port, row: [`${page.port} · alpha · Streamlit app`, true, streamlit] },
        { port: signIn.port, row: [`${signIn.port} · alpha · Streamlit app`, true, streamlit] },
        { port: site.port, row: [`${site.port} · alpha · Apache site`, true, `an Apache site, listed from its config · fixture.conf: sites.localhost → ${OWN}/public`] },
        { port: api.port, row: [`${api.port} · alpha · Alpha API`, true, `listed because you named its port (CodeWorks doesn't recognise its program as a web server) · node server.js (in ${OWN}/api)`] },
      ]).map((x) => x.row),
      [`${theirs.port} · Their dashboard`, false, "listed because you named its port (it is another user's program)"], // in no project: last
    ]);
    expect(others).toEqual([]);
    const groups = await sites.siteGroups(OWN);
    expect(groups.find((g) => g.title === 'alpha')!.links.map((l) => l.url)).toEqual(expect.arrayContaining([`http://localhost:${page.port}/`, `http://localhost:${signIn.port}/`, `http://localhost:${api.port}/`, `http://sites.localhost:${site.port}/`]));
    expect(groups.find((g) => g.kind === 'ports')!.links.map((l) => l.url)).toEqual([`http://localhost:${theirs.port}/`]);
    // Project pages' dev servers: alpha's own programs only, never its Apache site's port nor the program in no project.
    expect((await sites.projectPages(OWN)).servers.map((s) => s.url)).toEqual(byPort([page, signIn, api]).map((s) => `http://localhost:${s.port}/`));
    await new Promise((r) => setTimeout(r, 100));
    expect(all.map((s) => s.connections())).toEqual([0, 0, 0, 0, 0]);
  });

  it("gives each listed port its socket (this boot's id and the inodes 127.0.0.1 reaches), so a Preview window can tell the program it showed from the next", async () => {
    const VITE = 'users:(("node",pid=101,fd=20)) uid:1000';
    const ss = (vite: string) => [
      `LISTEN 0 511 127.0.0.1:5173 0.0.0.0:* ${VITE} ${vite} sk:1 <->`, // alpha's Vite
      'LISTEN 0 2048 0.0.0.0:8000 0.0.0.0:* users:(("python3",pid=102,fd=3)) uid:1000 ino:5002 sk:2 <->', // Gamma's uvicorn on 0.0.0.0…
      'LISTEN 0 2048 [::]:8000 [::]:* users:(("python3",pid=102,fd=4)) uid:1000 ino:5003 sk:3 v6only:1 <->', // …and an IPv6-only :: that 127.0.0.1 doesn't reach
      'LISTEN 0 511 127.0.0.1:5174 0.0.0.0:* users:(("node",pid=111,fd=21)) uid:1000 ino:5006 sk:4 <->', // beta's Vite on two sockets (SO_REUSEPORT)
      'LISTEN 0 511 127.0.0.1:5174 0.0.0.0:* users:(("node",pid=111,fd=20)) uid:1000 ino:5005 sk:5 <->',
      'LISTEN 0 511 *:8090 *:* ino:5004 sk:6 <->', // Apache (root's: ss shows no holder, but its inode)
      'LISTEN 0 4096 0.0.0.0:8080 0.0.0.0:* ino:5007 sk:7 <->', // another user's program, named below
      'LISTEN 0 5 127.0.0.1:9000 0.0.0.0:* users:(("python3",pid=103,fd=3))', // http.server, from an ss that gives no inode
      'LISTEN 0 511 127.0.0.1:3001 0.0.0.0:* users:(("node",pid=104,fd=21)) uid:1000 ino:5008 sk:8 <->', // node server.js: not listed
    ].join('\n');
    const sockets = async (vite: string, bootId?: () => string) => {
      const { ports, others } = await fixture({ ss: () => ss(vite), labels: () => ({ 8080: 'Containers dashboard' }), bootId }).webPorts(OWN);
      expect(others.some((o) => 'socket' in o), 'others carry no socket').toBe(false);
      return Object.fromEntries(ports.map((p) => [p.port, p.socket]));
    };
    expect(await sockets('ino:5001')).toEqual({
      5173: `${BOOT}:5001`, 5174: `${BOOT}:5005,5006`, 8000: `${BOOT}:5002`, 8090: `${BOOT}:5004`, 8080: `${BOOT}:5007`, 9000: undefined,
    });
    // Vite restarted (a new socket on the same port): another value, so a window that showed the old one doesn't reopen.
    expect((await sockets('ino:5011'))[5173]).toBe(`${BOOT}:5011`);
    // Without this boot's id an inode isn't enough to tell programs apart: no socket at all.
    expect(Object.values(await sockets('ino:5001', () => '')).every((s) => s === undefined)).toBe(true);
    expect(parseSs(ss('ino:5001')).find((p) => p.port === 8000)!.lines).toEqual([
      { host: '0.0.0.0', users: [{ proc: 'python3', pid: 102 }], ino: 5002 }, { host: '[::]', users: [{ proc: 'python3', pid: 102 }], ino: 5003 },
    ]);
    // The inode ss prints after the holders, whatever a program calls itself.
    expect(parseSs('LISTEN 0 511 127.0.0.1:5199 0.0.0.0:* users:(("web ino:1 x",pid=5,fd=3)) uid:1000 ino:777 sk:9 <->')[0].lines[0].ino).toBe(777);
  });

  it('lists Apache, every recognised web server of the owner\'s by project, and the ports he named; names the rest for mentioned ports', async () => {
    const sites = fixture({ labels: () => ({ 4000: 'Status board' }) });
    const { ports, others, listening } = await sites.webPorts(OWN);
    expect(ports.map((p) => p.title)).toEqual([
      '4000 · alpha · Status board', // The owner's name for a program that isn't a known web server
      '5173 · alpha · Vite dev server',
      '8765 · alpha · web app (uvicorn)', // an OAuth callback server is a uvicorn app too: listed, never asked
      '5174 · beta · Vite dev server', // another project's
      '8002 · beta · web app (gunicorn)', // its worker's and master's process titles
      '3000 · Gamma · Next.js server', // its server's process title
      '8000 · Gamma · web app (uvicorn)', // named after uvicorn, not its --reload child
      '8090 · Gamma · Apache site', // from Apache's config
      '8001 · web app (uvicorn) (in /home/u/scratch)', // in no project
      '9000 · Python http.server (in /tmp/fx)',
    ]);
    expect(ports.filter((p) => p.own).map((p) => p.port)).toEqual([4000, 5173, 8765]);
    const detail = (port: number) => ports.find((p) => p.port === port)!.detail;
    expect(detail(5173)).toBe(RECOGNISED('Vite dev server', `${ROOT}/alpha/app`, PROCS[101].cmd));
    expect(ports.find((p) => p.port === 5173)).toEqual({
      port: 5173, kind: 'dev', title: '5173 · alpha · Vite dev server', what: 'Vite dev server', detail: detail(5173), url: 'http://localhost:5173/',
      project: 'alpha', projectPath: OWN, own: true, listedAs: 'recognised',
    });
    expect(detail(8000)).toBe(RECOGNISED('web app (uvicorn)', `${ROOT}/Gamma/api`, PROCS[102].cmd));
    expect(detail(8002)).toBe(RECOGNISED('web app (gunicorn)', `${ROOT}/beta/api`, 'gunicorn: worker [app:app]')); // the first holder ss shows
    expect(detail(9000)).toBe(RECOGNISED('Python http.server', '/tmp/fx', PROCS[103].cmd));
    expect(detail(4000)).toBe(`listed because you named its port (CodeWorks doesn't recognise its program as a web server) · ruby status.rb (in ${ROOT}/alpha)`);
    expect(detail(8090)).toBe(`an Apache site, listed from its config · fixture.conf: gamma.localhost → ${ROOT}/Gamma`);
    expect(ports.find((p) => p.port === 8090)).toMatchObject({ kind: 'apache', url: 'http://gamma.localhost:8090/', project: 'Gamma', own: false });
    // Everything else: not listed, only named (for a port Claude mentions) with why it isn't listed.
    expect(others).toEqual([
      { port: 3001, title: '3001 · alpha · node server.js', detail: NOT_WEB },
      { port: 5037, title: '5037 · adb (in /home/u)', detail: 'not listed: port 5037 is kept for adb and the Android emulators' },
      { port: 5560, title: '5560 · alpha · Python http.server', detail: 'not listed: port 5560 is kept for adb and the Android emulators' },
      { port: 8080, title: '8080 · a system program', detail: "not listed: it is another user's program" },
      { port: 8085, title: '8085 · alpha · PHP built-in server', detail: "not listed: it is another user's program" },
      { port: 8554, title: '8554 · Android emulator (in /home/u)', detail: NOT_WEB },
      { port: 9005, title: '9005 · alpha · node firebase.js', detail: NOT_WEB },
      { port: 41817, title: '41817 · adb (in /home/u)', detail: NOT_WEB },
      { port: 45123, title: '45123 · alpha · Claude Code', detail: NOT_WEB },
      { port: 53682, title: '53682 · alpha · rclone', detail: NOT_WEB },
    ]);
    // CodeWorks itself (its pid on 9229, its own port 7600), OpenClaw's gateway (18789), SSH (22), port 80 and a port not
    // reachable at 127.0.0.1 (9100) are in neither list, but they are listening: a port Claude mentions there is never
    // "not running".
    const candidates = [...ports, ...others].map((p) => p.port);
    for (const port of [22, 80, 7600, 9100, 9229, 18789]) expect(candidates, String(port)).not.toContain(port);
    expect(listening).toEqual([22, 80, 3000, 3001, 4000, 5037, 5173, 5174, 5560, 7600, 8000, 8001, 8002, 8080, 8085, 8090, 8554, 8765, 9000, 9005, 9100, 9229, 18789, 41817, 45123, 53682]);
  });

  it('with no project of its own (no session, a folder session) the same ports are listed, none marked as its own', async () => {
    const sites = fixture();
    for (const own of [null, undefined]) {
      const { ports, others } = await sites.webPorts(own);
      expect(ports.map((p) => p.title)).toEqual([
        '5173 · alpha · Vite dev server', '8765 · alpha · web app (uvicorn)',
        '5174 · beta · Vite dev server', '8002 · beta · web app (gunicorn)',
        '3000 · Gamma · Next.js server', '8000 · Gamma · web app (uvicorn)', '8090 · Gamma · Apache site',
        '8001 · web app (uvicorn) (in /home/u/scratch)', '9000 · Python http.server (in /tmp/fx)',
      ]);
      expect(ports.some((p) => p.own)).toBe(false);
      expect(others.find((o) => o.port === 4000)).toEqual({ port: 4000, title: '4000 · alpha · ruby', detail: NOT_WEB });
    }
    // Another project's session puts its own first, then the rest in the same order.
    expect((await sites.webPorts(`${ROOT}/Gamma`)).ports.map((p) => p.port)).toEqual([3000, 8000, 8090, 5173, 8765, 5174, 8002, 8001, 9000]);
  });

  it("never lists another user's program by itself (root's, or one whose user can't be read), even a known web server; lists it once the owner names its port", async () => {
    // 8085: root's php -S in alpha (ss shows it as it would if CodeWorks ran as root); 8086: alpha's Vite whose user
    // can't be read.
    const ss = `${SS}\nLISTEN 0 511 127.0.0.1:8086 0.0.0.0:* users:(("node",pid=110,fd=4))`;
    const procs = { ...PROCS, 110: { cwd: `${ROOT}/alpha/web`, cmd: `node ${ROOT}/alpha/web/node_modules/.bin/vite --port 8086`, uid: undefined } };
    const { ports, others } = await fixture({ ss: () => ss, procs, labels: () => ({ 8080: 'Containers dashboard', 8085: 'Root PHP' }) }).webPorts(OWN);
    expect(ports.find((p) => p.port === 8080)).toMatchObject({ kind: 'other', title: '8080 · Containers dashboard', url: 'http://localhost:8080/', detail: "listed because you named its port (it is another user's program)" });
    expect(ports.find((p) => p.port === 8085)).toMatchObject({ title: '8085 · alpha · Root PHP', own: true });
    expect(ports.find((p) => p.port === 8085)!.detail).toBe(`listed because you named its port (it is another user's program) · php -S 127.0.0.1:8085 (in ${ROOT}/alpha)`);
    expect(ports.map((p) => p.port)).not.toContain(8086);
    expect(others.find((o) => o.port === 8086)).toEqual({ port: 8086, title: '8086 · alpha · Vite dev server', detail: "not listed: it is another user's program" });
  });

  it("rclone's sign-in page, adb, the emulators, Claude Code and firebase login are never listed by themselves, in a project's folder or in none", async () => {
    for (const cwd of [OWN, '/home/u']) {
      const procs = { ...PROCS, 117: { cwd, cmd: '/usr/bin/rclone config reconnect gdrive:' } };
      for (const own of [OWN, null, undefined]) {
        const sites = fixture({ procs });
        const { ports, others } = await sites.webPorts(own);
        const groups = await sites.siteGroups(own);
        for (const port of [53682, 5037, 41817, 8554, 45123, 9005]) {
          expect(ports.map((p) => p.port), `${port}: ${cwd}, session ${own}`).not.toContain(port);
          expect(others.map((o) => o.port), `${port}: ${cwd}, session ${own}`).toContain(port);
        }
        expect(groups.flatMap((g) => g.links.map((l) => l.url)).some((u) => /:(53682|5037|41817|8554|45123|9005)\//.test(u))).toBe(false);
      }
    }
    // In no project rclone is named by its folder.
    const sites = fixture({ procs: { ...PROCS, 117: { cwd: '/home/u', cmd: 'rclone authorize drive' } } });
    expect((await sites.webPorts(OWN)).others.find((o) => o.port === 53682)).toEqual({ port: 53682, title: '53682 · rclone (in /home/u)', detail: NOT_WEB });
  });

  it('whyNotListed: each condition on its own keeps a port off the list (named ports aside)', () => {
    const alpha = { name: 'alpha', real: OWN };
    const vite: Prog = { pid: 101, proc: 'node', cwd: `${OWN}/app`, cmd: `node ${OWN}/app/node_modules/.bin/vite --port 5173`, uid: ME, project: alpha };
    const ctx = { me: ME, self: CODEWORKS_PID };
    /** The port as one socket held by `vite` (changed by `over`) and `extra`, or as the sockets `reach` gives. */
    const check = (over: Partial<Prog> = {}, t: { port?: number; extra?: Prog[]; reach?: Prog[][] } = {}) =>
      whyNotListed({ port: t.port ?? 5173, reach: t.reach ?? [[{ ...vite, ...over }, ...(t.extra ?? [])]] }, ctx);
    expect(check()).toBeNull();
    // Never CodeWorks itself, as the program or holding its port too.
    expect(check({ pid: CODEWORKS_PID })).toBe('it is CodeWorks itself');
    expect(check({}, { extra: [{ ...vite, pid: CODEWORKS_PID }] })).toBe('it is CodeWorks itself');
    // The owner's own: every socket a connection to 127.0.0.1 reaches shows its holders, and each runs as CodeWorks' user.
    const OTHER_USER = "it is another user's program";
    expect(check({ uid: 0 })).toBe(OTHER_USER);
    expect(check({ uid: undefined })).toBe(OTHER_USER);
    expect(check({}, { extra: [{ ...vite, pid: 150, uid: 0 }] })).toBe(OTHER_USER);
    expect(whyNotListed({ port: 8080, reach: [] }, ctx)).toBe(OTHER_USER);
    expect(check({}, { reach: [[vite], []] }), 'a socket whose holder ss does not show').toBe(OTHER_USER);
    // Never adb's port or the emulators' (5037, 5554-5585), whatever runs there.
    for (const port of [5037, 5554, 5560, 5585]) expect(check({}, { port }), String(port)).toBe(`port ${port} is kept for adb and the Android emulators`);
    for (const port of [5036, 5038, 5553, 5586]) expect(check({}, { port }), String(port)).toBeNull();
    // A web server CodeWorks recognises, on every socket of the port.
    const NOT_RECOGNISED = "CodeWorks doesn't recognise its program as a web server";
    for (const cmd of [
      'node server.js', 'rclone authorize drive', 'rclone serve http /srv --addr 127.0.0.1:5173', 'adb -L tcp:5037 fork-server server --reply-fd 4',
      '/opt/android/sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64 -avd cw-test -grpc 8554', 'claude', 'node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js',
      'node /usr/lib/node_modules/firebase-tools/lib/bin/firebase.js login',
    ]) expect(check({ cmd }), cmd).toBe(NOT_RECOGNISED);
    const oneshot: Prog = { ...vite, pid: 150, proc: 'python3', cmd: 'python3 oneshot.py' };
    expect(check({}, { reach: [[vite], [oneshot]] })).toBe("another program shares its port at 127.0.0.1, and CodeWorks doesn't recognise that one as a web server");
    // uvicorn --reload: its child (not a known web server itself) shares the server's own socket.
    const child: Prog = { ...vite, pid: 151, proc: 'python3', cmd: '/usr/bin/python3 -c from multiprocessing.spawn import spawn_main; spawn_main(tracker_fd=5, pipe_handle=7) --multiprocessing-fork' };
    expect(check({ cmd: `/usr/bin/python3 ${OWN}/.venv/bin/uvicorn main:app --reload --port 8000` }, { port: 8000, extra: [child] })).toBeNull();
    // What no longer matters, now that nothing is sent: the project it runs in, sign-in words, which of its ports.
    expect(check({ cwd: '/tmp/fx', project: undefined })).toBeNull();
    expect(check({ cwd: `${ROOT}/beta/web`, project: { name: 'beta', real: `${ROOT}/beta` } })).toBeNull();
    expect(check({ cmd: `node ${OWN}/sso-portal/node_modules/.bin/vite` })).toBeNull();
    expect(check({ cmd: `/usr/bin/python3 ${OWN}/.venv/bin/uvicorn oauth_callback:app --port 8765` }, { port: 8765 })).toBeNull();
    expect(check({}, { port: 41234 })).toBeNull();
  });

  it('lists only what a connection to 127.0.0.1 reaches, never a program on ::1 or an IPv6-only :: in place of another', async () => {
    const P = 8095;
    const vite = { cwd: `${OWN}/app`, cmd: `node ${OWN}/app/node_modules/.bin/vite --port ${P}` };
    const oneshot = { cwd: `${OWN}/tools`, cmd: 'python3 oneshot.py' };
    const run = (lines: string[]) => fixture({ ss: () => lines.join('\n'), procs: { 501: vite, 502: oneshot } }).webPorts(OWN);
    const VITE_V6 = `LISTEN 0 511 [::1]:${P} [::]:* users:(("node",pid=501,fd=20))`;
    // Vite on ::1, and a one-shot program of the same project on 127.0.0.1, where Preview's request would go: named after it.
    const a = await run([VITE_V6, `LISTEN 0 5 127.0.0.1:${P} 0.0.0.0:* users:(("python3",pid=502,fd=3))`]);
    expect(a.ports).toEqual([]);
    expect(a.others).toEqual([{ port: P, title: `${P} · alpha · python3`, detail: NOT_WEB }]);
    // Vite on ::1, and another user's program on 0.0.0.0 (ss shows no holder): that program's port.
    const b = await run([VITE_V6, `LISTEN 0 4096 0.0.0.0:${P} 0.0.0.0:*`]);
    expect(b.ports).toEqual([]);
    expect(b.others).toEqual([{ port: P, title: `${P} · a system program`, detail: "not listed: it is another user's program" }]);
    // The same when a socket 127.0.0.1 reaches shows no holder beside one that shows Vite.
    const b2 = await run([`LISTEN 0 511 127.0.0.1:${P} 0.0.0.0:* users:(("node",pid=501,fd=20))`, `LISTEN 0 4096 0.0.0.0:${P} 0.0.0.0:*`]);
    expect(b2.ports).toEqual([]);
    expect(b2.others).toEqual(b.others);
    // Vite alone on an IPv6-only :: or on ::1: 127.0.0.1 doesn't reach it, so it isn't a candidate (but it listens).
    for (const line of [`LISTEN 0 511 [::]:${P} [::]:* users:(("node",pid=501,fd=20))`, VITE_V6]) {
      const c = await run([line]);
      expect([...c.ports, ...c.others]).toEqual([]);
      expect(c.listening).toEqual([P]);
    }
    // Two sockets on 127.0.0.1:P (SO_REUSEPORT), one held by a program that isn't a known web server.
    const d = await run([`LISTEN 0 511 127.0.0.1:${P} 0.0.0.0:* users:(("node",pid=501,fd=20))`, `LISTEN 0 5 127.0.0.1:${P} 0.0.0.0:* users:(("python3",pid=502,fd=3))`]);
    expect(d.ports).toEqual([]);
    expect(d.others).toEqual([{ port: P, title: `${P} · alpha · Vite dev server`, detail: "not listed: another program shares its port at 127.0.0.1, and CodeWorks doesn't recognise that one as a web server" }]);
    // A dual-stack :: (ss prints it "*") is reached at 127.0.0.1: listed, as on 127.0.0.1 or 0.0.0.0.
    for (const host of ['*', '127.0.0.1', '0.0.0.0']) expect((await run([`LISTEN 0 511 ${host}:${P} *:* users:(("node",pid=501,fd=20))`])).ports.map((p) => p.title), host).toEqual([`${P} · alpha · Vite dev server`]);
  });

  it("A Python web app: its real command line is recognised and listed under its project", async () => {
    // As a Python web app runs it (a fixture: the live program is never looked at).
    const DW = '/srv/www/drawkit';
    const cmd = `${DW}/.venv/bin/python3 ${DW}/.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000`;
    expect(knownWebServer(cmd)).toBe('web app (uvicorn)');
    const sites = fixture({
      projects: [...PROJECTS, { name: 'drawkit', path: DW }],
      ss: () => 'LISTEN 0 2048 0.0.0.0:8000 0.0.0.0:* users:(("python3",pid=801,fd=6))',
      procs: { 801: { cwd: `${DW}/backend`, cmd } },
      conf: () => '',
    });
    const own = await sites.webPorts(DW);
    expect(own.ports).toEqual([{
      port: 8000, kind: 'dev', title: '8000 · drawkit · web app (uvicorn)', what: 'web app (uvicorn)', url: 'http://localhost:8000/',
      detail: RECOGNISED('web app (uvicorn)', `${DW}/backend`, cmd), project: 'drawkit', projectPath: DW, own: true, listedAs: 'recognised',
    }]);
    expect(own.others).toEqual([]);
    // Another project's session and a folder session list it too, under its project.
    for (const s of [OWN, null]) expect((await sites.webPorts(s)).ports.map((p) => [p.title, p.own])).toEqual([['8000 · drawkit · web app (uvicorn)', false]]);
    // The Browser window's list puts it in that project's group.
    const groups = await sites.siteGroups(OWN);
    expect(groups.map((g) => [g.title, g.links.map((l) => [l.title, l.url])])).toEqual([['drawkit', [['web app (uvicorn) · port 8000', 'http://localhost:8000/']]]]);
  });

  it('Claude Code is named by its program, never by an argument: a server serving a folder named claude is still listed', async () => {
    for (const cmd of [
      'claude', '/home/u/.local/bin/claude --resume', '/home/u/.local/share/claude/versions/2.1.3 --resume', 'node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js',
      'node /home/u/.npm/_npx/1a2b/node_modules/.bin/claude', 'node /srv/x/node_modules/.bin/../@anthropic-ai/claude-code/cli.js',
    ]) {
      expect(describeCommand(cmd), cmd).toBe('Claude Code');
      expect(knownWebServer(cmd), cmd).toBeNull();
    }
    const http = 'python3 -m http.server 4200 --directory /home/u/claude';
    const vite = `node ${OWN}/app/node_modules/.bin/vite --port 5175 --base /claude`;
    expect(describeCommand(http)).toBe('Python http.server');
    expect(describeCommand('node /srv/claude/server.js')).toBe('node server.js');
    const ss = ['LISTEN 0 5 127.0.0.1:4200 0.0.0.0:* users:(("python3",pid=601,fd=3))', 'LISTEN 0 511 127.0.0.1:5175 0.0.0.0:* users:(("node",pid=602,fd=20))'].join('\n');
    const sites = fixture({ ss: () => ss, procs: { 601: { cwd: `${OWN}/docs`, cmd: http }, 602: { cwd: `${OWN}/app`, cmd: vite } } });
    expect((await sites.webPorts(OWN)).ports.map((p) => p.title)).toEqual(['4200 · alpha · Python http.server', '5175 · alpha · Vite dev server']);
  });

  it("an own copy's dev server is tied to that copy (its folder, named by its project and copy), so the copy's session can check it", async () => {
    // A recorded copy of alpha, in CodeWorks' copies folder outside every project (only the record: ownCopyAt reads no disk).
    const copy = { name: 'copy-1', path: `/srv/fx/copies/${projectKey(OWN)}/copy-1`, project: OWN, branch: 'cw/copy-1', base: 'abc', from: 'main', at: 1 };
    loadOwnCopies({ get: () => ({ [copy.path]: copy }) } as unknown as KV);
    try {
      const vite = `node ${copy.path}/node_modules/.bin/vite --port 5176`;
      const sites = fixture({ ss: () => 'LISTEN 0 511 127.0.0.1:5176 0.0.0.0:* users:(("node",pid=603,fd=20))', procs: { 603: { cwd: `${copy.path}/web`, cmd: vite } }, conf: () => '' });
      expect((await sites.webPorts(OWN)).ports).toMatchObject([{ port: 5176, title: '5176 · alpha › copy-1 · Vite dev server', project: 'alpha › copy-1', projectPath: copy.path, own: false }]);
    } finally { loadOwnCopies({ get: () => ({}) } as unknown as KV); }
  });

  it("a port the owner named is listed in every session, whatever runs it, but never CodeWorks' own", async () => {
    const labels = { 4000: 'Status board', 53682: 'Drive sign-in', 9229: 'CodeWorks inspector', 7600: 'CodeWorks', 5037: 'adb' };
    const sites = fixture({ labels: () => labels });
    for (const own of [OWN, `${ROOT}/beta`, null]) {
      const { ports, others } = await sites.webPorts(own);
      expect(ports.find((p) => p.port === 4000)!.title, String(own)).toBe('4000 · alpha · Status board');
      expect(ports.find((p) => p.port === 53682)!.detail).toBe(`listed because you named its port (CodeWorks doesn't recognise its program as a web server) · rclone authorize drive (in ${OWN})`);
      expect(ports.find((p) => p.port === 5037)!.detail).toMatch(/^listed because you named its port \(port 5037 is kept for adb and the Android emulators\) · adb /);
      // CodeWorks itself (its pid's 9229, its own 7600) is never listed, named or not.
      for (const port of [7600, 9229]) expect([...ports, ...others].map((p) => p.port), `${port}, session ${own}`).not.toContain(port);
      expect(others.map((o) => o.port)).not.toContain(4000);
    }
  });

  it("says why each port is listed (listedAs): Apache's, a recognised web server, or only because the owner named it, with why it wouldn't be listed otherwise", async () => {
    // Named: a program that isn't a known web server (4000), rclone's sign-in page (53682), adb's port (5037), root's
    // program (8080), a recognised web server (8000) and an Apache site (8090). Naming changes only what the last two are
    // called, never why they are listed: the Preview window treats a port Claude mentions there by why it is listed.
    const labels = { 4000: 'Status board', 53682: 'Drive sign-in', 5037: 'adb', 8080: 'Containers dashboard', 8000: 'Parts API', 8090: 'Gamma site' };
    const { ports } = await fixture({ labels: () => labels }).webPorts(OWN);
    const why = Object.fromEntries(ports.map((p) => [p.port, [p.listedAs, p.notListed]]));
    expect(why).toEqual({
      4000: ['named', "CodeWorks doesn't recognise its program as a web server"],
      53682: ['named', "CodeWorks doesn't recognise its program as a web server"],
      5037: ['named', 'port 5037 is kept for adb and the Android emulators'],
      8080: ['named', "it is another user's program"],
      5173: ['recognised', undefined], 8765: ['recognised', undefined], 5174: ['recognised', undefined], 8002: ['recognised', undefined],
      3000: ['recognised', undefined], 8000: ['recognised', undefined], 8001: ['recognised', undefined], 9000: ['recognised', undefined],
      8090: ['apache', undefined],
    });
    // notListed is the reason the detail gives, from the same check (never read back from the detail).
    for (const p of ports.filter((x) => x.listedAs === 'named')) expect(p.detail.startsWith(`listed because you named its port (${p.notListed})`), String(p.port)).toBe(true);
    expect(ports.find((p) => p.port === 8000)).toMatchObject({ title: '8000 · Gamma · Parts API', listedAs: 'recognised' });
    expect(ports.find((p) => p.port === 8090)).toMatchObject({ title: '8090 · Gamma · Gamma site', kind: 'apache', listedAs: 'apache' });
    expect(ports.filter((p) => p.listedAs !== 'named').some((p) => 'notListed' in p)).toBe(false);
  });

  it("Project pages' dev servers are the project's own entries in Preview's list: never rclone, adb, Claude Code, firebase login or a program in a folder above it", async () => {
    // python3 -m http.server run from the folder above every project: the old list called it a dev server of each. And an
    // Apache site of alpha's own on port 8098: one of its sites (listed under them), never one of its dev servers.
    const ss = `${SS}\nLISTEN 0 5 127.0.0.1:9300 0.0.0.0:* users:(("python3",pid=130,fd=3))\nLISTEN 0 511 *:8098 *:*`;
    const conf = `${CONF}\n<VirtualHost *:8098>\n  ServerName alpha-docs.localhost\n  DocumentRoot ${ROOT}/alpha/docs\n</VirtualHost>`;
    const sites = fixture({ ss: () => ss, conf: () => conf, procs: { ...PROCS, 130: { cwd: ROOT, cmd: 'python3 -m http.server 9300' } }, labels: () => ({ 4000: 'Status board' }) });
    expect((await sites.webPorts(OWN)).ports.find((p) => p.port === 8098)).toMatchObject({ kind: 'apache', own: true });
    const { servers, sites: apacheSites } = await sites.projectPages(OWN);
    expect(apacheSites.map((s) => s.url)).toContain('http://alpha-docs.localhost:8098/');
    expect(servers.map((s) => [s.title, s.url])).toEqual([
      ['Status board (port 4000)', 'http://localhost:4000/'],
      ['Vite dev server (port 5173)', 'http://localhost:5173/'],
      ['web app (uvicorn) (port 8765)', 'http://localhost:8765/'],
    ]);
    expect(servers[1].detail).toBe(RECOGNISED('Vite dev server', `${ROOT}/alpha/app`, PROCS[101].cmd));
    // The server above every project is listed in Preview, in no project.
    expect((await sites.webPorts(OWN)).ports.find((p) => p.port === 9300)).toMatchObject({ title: `9300 · Python http.server (in ${ROOT})`, own: false });
  });

  it("uses the owner's own name for a port in place of what it is", async () => {
    expect((await fixture({ labels: () => ({ 8000: 'Parts API docs' }) }).webPorts()).ports.find((p) => p.port === 8000)?.title).toBe('8000 · Gamma · Parts API docs');
  });

  it('a port with no project keeps its folder in what it is; a port several programs hold is named after its web server', async () => {
    const sites = fixture();
    expect((await sites.ports()).find((p) => p.port === 9000)).toMatchObject({ kind: 'dev', project: undefined, what: 'Python http.server (in /tmp/fx)', pid: 103 });
    expect((await sites.ports()).find((p) => p.port === 8000)).toMatchObject({ pid: 102, what: 'web app (uvicorn)', project: 'Gamma' });
  });
});

describe('Known web servers, by command line and process title', () => {
  it('recognises each one and names it', () => {
    const X = '/srv/x';
    const known: Array<[string, string]> = [
      [`node ${X}/node_modules/.bin/vite --port 5173`, 'Vite dev server'],
      [`node ${X}/node_modules/vite/bin/vite.js`, 'Vite dev server'],
      [`/usr/bin/node --max-old-space-size=4096 ${X}/node_modules/.bin/vite preview --port 4173`, 'Vite dev server'],
      [`node ${X}/node_modules/.bin/next dev`, 'Next.js dev server'],
      [`node ${X}/node_modules/next/dist/bin/next start -p 3000`, 'Next.js server'],
      ['next-server (v14.2.3)', 'Next.js server'],
      [`node ${X}/node_modules/.bin/nuxi dev`, 'Nuxt dev server'],
      [`node ${X}/node_modules/nuxt/bin/nuxt.mjs dev --port 3001`, 'Nuxt dev server'],
      [`node ${X}/node_modules/.bin/astro dev --port 4321`, 'Astro dev server'],
      [`node ${X}/node_modules/.bin/remix dev`, 'Remix dev server'],
      [`node ${X}/node_modules/.bin/remix-serve ./build/index.js`, 'Remix app server'],
      [`node ${X}/node_modules/@remix-run/serve/dist/cli.js ./build/index.js`, 'Remix app server'],
      [`node ${X}/node_modules/.bin/webpack serve --mode development`, 'webpack dev server'],
      [`node ${X}/node_modules/.bin/webpack-dev-server --port 8080`, 'webpack dev server'],
      [`node ${X}/node_modules/.bin/parcel index.html`, 'Parcel dev server'],
      [`node ${X}/node_modules/react-scripts/scripts/start.js`, 'React dev server (react-scripts)'],
      [`node ${X}/node_modules/.bin/react-scripts start`, 'React dev server (react-scripts)'],
      [`node ${X}/node_modules/.bin/ng serve --port 4200`, 'Angular dev server (ng serve)'],
      [`node ${X}/node_modules/@angular/cli/bin/ng.js serve`, 'Angular dev server (ng serve)'],
      [`node ${X}/node_modules/.bin/vue-cli-service serve`, 'Vue dev server (vue-cli-service)'],
      [`node ${X}/node_modules/.bin/gatsby develop`, 'Gatsby dev server'],
      [`node ${X}/node_modules/.bin/eleventy --serve`, 'Eleventy dev server'],
      [`node ${X}/node_modules/@11ty/eleventy/cmd.cjs --serve --port=8081`, 'Eleventy dev server'],
      [`node ${X}/node_modules/.bin/storybook dev -p 6006`, 'Storybook'],
      [`node ${X}/node_modules/.bin/start-storybook -p 6006`, 'Storybook'],
      ['php -S 127.0.0.1:8000 -t public', 'PHP built-in server'],
      [`/usr/bin/php8.5 -S 127.0.0.1:8000 ${X}/vendor/laravel/framework/src/Illuminate/Foundation/resources/server.php`, 'PHP built-in server'],
      ['php artisan serve --port=8000', 'Laravel (php artisan serve)'],
      ['python3 -m http.server 9000 --bind 127.0.0.1', 'Python http.server'],
      ['python -m SimpleHTTPServer 8000', 'Python http.server'],
      [`${X}/.venv/bin/python3 ${X}/.venv/bin/flask --app hello run --port 5000`, 'Flask'],
      [`/usr/bin/python3 ${X}/.venv/bin/uvicorn main:app --port 8000`, 'web app (uvicorn)'],
      ['/srv/www/drawkit/.venv/bin/python3 /srv/www/drawkit/.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000', 'web app (uvicorn)'],
      ['python3 -m uvicorn main:app --reload', 'web app (uvicorn)'],
      [`${X}/.venv/bin/python3 ${X}/.venv/bin/gunicorn -b 127.0.0.1:8001 app:app`, 'web app (gunicorn)'],
      ['gunicorn: master [app:app]', 'web app (gunicorn)'],
      ['gunicorn: worker [app:app]', 'web app (gunicorn)'],
      [`${X}/.venv/bin/python3 ${X}/.venv/bin/hypercorn main:app --bind 127.0.0.1:8002`, 'web app (hypercorn)'],
      [`${X}/.venv/bin/python3 ${X}/.venv/bin/daphne -p 8003 proj.asgi:application`, 'web app (daphne)'],
      ['python3 manage.py runserver 0.0.0.0:8000', 'Django dev server'],
      [`${X}/.venv/bin/python3 ${X}/.venv/bin/streamlit run app.py`, 'Streamlit app'],
      ['ruby bin/rails server -p 3000', 'Rails server'],
      ['ruby bin/rails s', 'Rails server'],
      ['puma 6.4.2 (tcp://127.0.0.1:3000) [myapp]', 'web app (puma)'],
      [`ruby ${X}/bin/puma -C config/puma.rb`, 'web app (puma)'],
      ['ruby /usr/bin/rackup config.ru', 'web app (rackup)'],
      ['ruby /usr/bin/bundle exec rackup -p 9292', 'web app (rackup)'],
      ['hugo server -D', 'Hugo server'],
      ['ruby /usr/bin/jekyll serve --livereload', 'Jekyll server'],
      ['node /usr/local/bin/http-server -p 8080', 'http-server'],
      [`node ${X}/node_modules/.bin/live-server --port=8081`, 'live-server'],
      ['node /home/u/.npm/_npx/9a1b/node_modules/.bin/serve -s build', 'serve (static files)'],
      ['npm run dev', 'npm run dev'],
      ['npm start', 'npm start'],
      ['node /usr/lib/node_modules/npm/bin/npm-cli.js run start', 'npm run start'],
      ['npm --prefix web run preview', 'npm run preview'],
      ['pnpm run preview', 'pnpm run preview'],
      ['node /usr/lib/node_modules/pnpm/bin/pnpm.cjs dev', 'pnpm dev'],
      ['yarn dev', 'yarn dev'],
      ['bun run dev', 'bun run dev'],
      ['bun run serve', 'bun run serve'],
      // pnpm's .bin entries are shell scripts that run node on "…/node_modules/.bin/../<package>/<file>".
      [`node ${X}/node_modules/.bin/../astro/astro.js dev`, 'Astro dev server'],
      [`node ${X}/node_modules/.bin/../parcel/lib/bin.js index.html`, 'Parcel dev server'],
      [`node ${X}/node_modules/.bin/../gatsby/cli.js develop`, 'Gatsby dev server'],
      [`node ${X}/node_modules/.bin/../@11ty/eleventy/cmd.cjs --serve`, 'Eleventy dev server'],
      [`node ${X}/node_modules/.bin/../storybook/bin/index.cjs dev -p 6006`, 'Storybook'],
      [`node ${X}/node_modules/.bin/../live-server/live-server.js`, 'live-server'],
      [`node ${X}/node_modules/.bin/../serve/build/main.js -s build`, 'serve (static files)'],
      [`node ${X}/node_modules/.bin/../@remix-run/dev/dist/cli.js vite:dev`, 'Remix dev server'],
      [`node ${X}/node_modules/.bin/../@remix-run/serve/dist/cli.js build/index.js`, 'Remix app server'],
      [`node ${X}/node_modules/.bin/../vite/bin/vite.js --port 5173`, 'Vite dev server'],
      [`node ${X}/node_modules/.pnpm/next@14.2.3/node_modules/next/dist/bin/next dev`, 'Next.js dev server'],
      // More dev and app servers.
      [`node ${X}/node_modules/.bin/vitepress dev docs`, 'VitePress dev server'],
      [`node ${X}/node_modules/vitepress/bin/vitepress.js preview docs`, 'VitePress preview server'],
      [`node ${X}/node_modules/.bin/docusaurus start`, 'Docusaurus dev server'],
      [`node ${X}/node_modules/@docusaurus/core/bin/docusaurus.mjs serve`, 'Docusaurus server'],
      [`python3 ${X}/.venv/bin/mkdocs serve`, 'MkDocs server'],
      ['python3 -m mkdocs serve -a 127.0.0.1:8001', 'MkDocs server'],
      [`${X}/.venv/bin/uwsgi --http :8000 --module app`, 'web app (uWSGI)'],
      ['uwsgi --http-socket 127.0.0.1:8000 --wsgi-file app.py', 'web app (uWSGI)'],
      [`node ${X}/node_modules/.bin/browser-sync start --server`, 'Browsersync'],
      [`${X}/.venv/bin/python3 ${X}/.venv/bin/fastapi dev main.py`, 'web app (FastAPI)'],
      [`${X}/.venv/bin/python3 ${X}/.venv/bin/fastapi run app/main.py --port 8000`, 'web app (FastAPI)'],
      [`${X}/.venv/bin/python3 ${X}/.venv/bin/waitress-serve --listen=127.0.0.1:8080 app:app`, 'web app (waitress)'],
      ['python3 -m waitress --port=8080 app:app', 'web app (waitress)'],
      [`${X}/.venv/bin/python3 ${X}/.venv/bin/granian --interface asgi main:app`, 'web app (granian)'],
    ];
    for (const [cmd, name] of known) {
      expect(knownWebServer(cmd), cmd).toBe(name);
      expect(describeCommand(cmd), cmd).toBe(name);
    }
  });

  it("generic interpreters and binaries, a script of one's own, Claude Code, adb, emulators and rclone are not", () => {
    const X = '/srv/x';
    for (const cmd of [
      'node server.js', `node ${X}/app/index.js`, `node ${X}/vite.js`, 'node serve.js', `node ${X}/node_modules/some-tool/bin/serve.js`,
      'node -e require("http").createServer().listen(3000)', 'python app.py', `python3 ${X}/uvicorn.py`, 'python3 -c import http.server',
      'deno run -A main.ts', 'bun x.ts', 'bun run build', 'java -jar app.jar', 'go run .', `${X}/bin/myserver --port 9000`,
      'claude', 'node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js', 'adb -L tcp:5037 fork-server server --reply-fd 4',
      '/opt/android/sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64 -avd cw-test -grpc 8554', '/opt/android/sdk/emulator/emulator -avd cw-test',
      'rclone authorize drive', 'rclone serve http /srv --addr 127.0.0.1:8095', 'ollama serve', 'npm run build', 'npm install',
      `node ${X}/node_modules/.bin/next build`, `node ${X}/node_modules/react-scripts/scripts/build.js`, 'flask routes', 'ruby status.rb',
      'node /usr/lib/node_modules/firebase-tools/lib/bin/firebase.js login', '/usr/bin/python3 -c from multiprocessing.spawn import spawn_main',
      `node ${X}/node_modules/.bin/../astro/astro.js build`, `node ${X}/node_modules/.bin/../some-tool/bin/serve.js`,
      `node ${X}/node_modules/.bin/vitepress build docs`, `node ${X}/node_modules/.bin/docusaurus build`, `python3 ${X}/.venv/bin/mkdocs build`,
      `${X}/.venv/bin/uwsgi --socket :3031 --module app`, `${X}/.venv/bin/python3 ${X}/.venv/bin/fastapi --help`,
      `node ${X}/node_modules/.bin/browser-sync reload`, 'python3 main.py', 'python3 -c import uvicorn; uvicorn.run("app:app")',
      `node ${X}/node_modules/.bin/tsx src/index.ts`, 'node server/dist/index.js',
    ]) expect(knownWebServer(cmd), cmd).toBeNull();
  });

  it("describeCommand keeps today's names for the rest", () => {
    expect(describeCommand('node server.js')).toBe('node server.js');
    expect(describeCommand('/usr/bin/node --inspect=127.0.0.1:9229 server/dist/index.js')).toBe('node index.js');
    expect(describeCommand('npm run build:watch')).toBe('npm run build:watch');
    expect(describeCommand('deno run -A main.ts')).toBe('Deno');
    expect(describeCommand('bun x.ts')).toBe('Bun');
    expect(describeCommand('java -jar app.jar')).toBe('Java app');
    expect(describeCommand('/usr/bin/rclone authorize drive')).toBe('rclone');
    expect(describeCommand('ruby status.rb')).toBe('ruby');
    expect(describeCommand('node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js')).toBe('Claude Code');
    expect(describeCommand('/opt/android/sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64 -avd cw-test')).toBe('Android emulator');
  });

  it('parseSs keeps every program sharing a port, newest first as ss lists them, socket by socket', () => {
    const [p] = parseSs('LISTEN 0 2048 0.0.0.0:8000 0.0.0.0:* users:(("python3",pid=123,fd=3),("python3",pid=102,fd=3))\nLISTEN 0 2048 [::]:8000 [::]:* users:(("python3",pid=123,fd=4))');
    expect(p).toEqual({
      port: 8000, pid: 123, proc: 'python3', loopback: true, users: [{ proc: 'python3', pid: 123 }, { proc: 'python3', pid: 102 }],
      lines: [{ host: '0.0.0.0', users: [{ proc: 'python3', pid: 123 }, { proc: 'python3', pid: 102 }] }, { host: '[::]', users: [{ proc: 'python3', pid: 123 }] }],
    });
  });

  it('what a connection to 127.0.0.1 reaches, as ss prints the address (checked against real sockets on 2026-10-13)', () => {
    // ss prints a dual-stack :: socket as "*" and an IPv6-only one as "[::]".
    for (const host of ['127.0.0.1', '0.0.0.0', '*', '[::ffff:127.0.0.1]', '[::ffff:0.0.0.0]', '0.0.0.0%lo', '127.0.0.1%lo']) expect(reachesLoopback(host), host).toBe(true);
    for (const host of ['[::]', '[::1]', '127.0.0.2', '127.0.1.1', '192.168.200.100', '100.64.0.5', '0.0.0.0%eth0', '*%wlan0']) expect(reachesLoopback(host), host).toBe(false);
    expect(parseSs('LISTEN 0 511 [::1]:5173 [::]:*  users:(("node",pid=101,fd=20))\nLISTEN 0 511 [::]:5174 [::]:* users:(("node",pid=111,fd=20))').map((p) => p.loopback)).toEqual([false, false]);
  });
});

describe('Browser window: every Apache site it may open, grouped by project', () => {
  it("groups by the project holding each site's folder: own project first, then A to Z, then the rest", async () => {
    const groups = await fixture().siteGroups(`${ROOT}/beta`);
    expect(groups.map((g) => [g.title, g.kind, !!g.own])).toEqual([
      ['beta', 'project', true],
      ['alpha', 'project', false],
      ['Gamma', 'project', false],
      ['Not in a project', 'none', false],
      ['Other web pages on this server', 'ports', false],
    ]);
    const by = Object.fromEntries(groups.map((g) => [g.title, g.links.map((l) => [l.title, l.url])]));
    // Alias paths: a row each, under the project holding the Alias's folder, on the vhost they belong to; then the
    // project's web servers from Preview's list.
    expect(by.beta).toEqual([
      ['beta/notes', 'http://192.0.2.10/notes/'],
      ['beta/web (https)', 'https://box.localhost/beta/'],
      ['Vite dev server · port 5174', 'http://localhost:5174/'],
      ['web app (gunicorn) · port 8002', 'http://localhost:8002/'],
    ]);
    // http and https alike; a name that doesn't point here and isn't its port's default site can't be opened: left out.
    // Another project's web servers join it after its sites.
    expect(by.alpha).toEqual([
      ['box.localhost', 'http://box.localhost/'],
      ['box.localhost (https)', 'https://box.localhost/'],
      ['Vite dev server · port 5173', 'http://localhost:5173/'],
      ['web app (uvicorn) · port 8765', 'http://localhost:8765/'],
    ]);
    // Apache's own port 8090 is listed once, from its config, not again as a port.
    expect(by.Gamma).toEqual([
      ['gamma.localhost', 'http://gamma.localhost:8090/'],
      ['Next.js server · port 3000', 'http://localhost:3000/'],
      ['web app (uvicorn) · port 8000', 'http://localhost:8000/'],
    ]);
    // A site above every project (DocumentRoot /srv/fx/www) and one with no folder of its own (a proxy).
    expect(by['Not in a project']).toEqual([
      [ROOT, 'http://192.0.2.10/'],
      ['no folder of its own', 'http://192.0.2.10:8081/'],
    ]);
    // Root's program on 8080 isn't here (until the owner names its port); nor is anything that isn't a recognised web server
    // (node server.js, rclone, adb, the emulator, Claude Code, CodeWorks) or one on a port kept for the emulators (5560).
    expect(by['Other web pages on this server']).toEqual([
      ['web app (uvicorn) (in /home/u/scratch) · port 8001', 'http://localhost:8001/'],
      ['Python http.server (in /tmp/fx) · port 9000', 'http://localhost:9000/'],
    ]);
    // The rows of web servers say what they are and that nothing is sent, as in Preview.
    const row = (title: string) => groups.flatMap((g) => g.links).find((l) => l.title === title)!;
    expect(row('Vite dev server · port 5173').detail).toBe(RECOGNISED('Vite dev server', `${ROOT}/alpha/app`, PROCS[101].cmd));
    expect(row('Python http.server (in /tmp/fx) · port 9000').detail).toBe(RECOGNISED('Python http.server', '/tmp/fx', PROCS[103].cmd));
    // Never CodeWorks' own ports (7443, 7444, 7600-7699): the Browser window refuses them.
    const urls = groups.flatMap((g) => g.links.map((l) => l.url));
    expect(urls.some((u) => /:(7443|7444|76\d\d|9229|5560)\//.test(u))).toBe(false);
    expect(groups.find((g) => g.title === 'codeworks')).toBeUndefined();
    expect(new Set(urls).size).toBe(urls.length); // one row per URL
    expect(groups[0].project).toEqual({ name: 'beta', path: `${ROOT}/beta` });
    expect(groups.find((g) => g.title === 'alpha')!.links[1].detail).toBe(`Apache box.localhost on port 443 (https) serving ${ROOT}/alpha/public (fixture.conf)`);
  });

  it('a folder session (no project of its own) gets the projects A to Z, nothing marked as its own', async () => {
    const groups = await fixture().siteGroups(null);
    expect(groups.map((g) => g.title)).toEqual(['alpha', 'beta', 'Gamma', 'Not in a project', 'Other web pages on this server']);
    expect(groups.some((g) => g.own)).toBe(false);
    expect(groups.find((g) => g.title === 'alpha')!.links.find((l) => l.url === 'http://localhost:5173/')!.detail).toBe(RECOGNISED('Vite dev server', `${ROOT}/alpha/app`, PROCS[101].cmd));
  });

  it("reads Apache's sites again on every call", async () => {
    let conf = CONF;
    const sites = fixture({ conf: () => conf });
    expect((await sites.siteGroups()).flatMap((g) => g.links.map((l) => l.url))).not.toContain('http://delta.localhost:8095/');
    conf += `\n<VirtualHost *:8095>\n  ServerName delta.localhost\n  DocumentRoot ${ROOT}/beta/delta\n</VirtualHost>`;
    const beta = (await sites.siteGroups()).find((g) => g.title === 'beta')!;
    expect(beta.links.map((l) => [l.title, l.url])).toContainEqual(['delta.localhost', 'http://delta.localhost:8095/']);
  });

  it("finds a site's project through links: a project folder that is a link to the real folder", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-sites-'));
    try {
      fs.mkdirSync(path.join(tmp, 'real', 'omega', 'public'), { recursive: true });
      fs.mkdirSync(path.join(tmp, 'www'));
      fs.symlinkSync(path.join(tmp, 'real', 'omega'), path.join(tmp, 'www', 'omega'));
      const sites = fixture({
        projects: [{ name: 'omega', path: path.join(tmp, 'www', 'omega') }],
        conf: () => `<VirtualHost *:8097>\n  ServerName omega.localhost\n  DocumentRoot ${path.join(tmp, 'real', 'omega', 'public')}\n</VirtualHost>`,
        ss: () => '',
      });
      const groups = await sites.siteGroups(path.join(tmp, 'real', 'omega'));
      expect(groups).toHaveLength(1);
      expect(groups[0]).toMatchObject({ title: 'omega', own: true, links: [{ title: 'omega.localhost', url: 'http://omega.localhost:8097/' }] });
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });

  it("a project nested in another is its own, even one that is a link to a shorter real path; its programs are not the outer project's", async () => {
    // outer/ holds a plain inner project (outer/inner) and one that is a link to a shorter real path (outer/linked → l).
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-nest-'));
    try {
      const outer = path.join(tmp, 'www', 'outer');
      for (const d of [path.join(outer, 'pub'), path.join(outer, 'inner', 'public'), path.join(outer, 'inner', 'app'), path.join(tmp, 'l', 'public'), path.join(tmp, 'l', 'app')]) fs.mkdirSync(d, { recursive: true });
      fs.symlinkSync(path.join(tmp, 'l'), path.join(outer, 'linked'));
      const vite = (dir: string, port: number) => ({ cwd: dir, cmd: `node ${dir}/node_modules/.bin/vite --port ${port}` });
      const sites = fixture({
        projects: [{ name: 'outer', path: outer }, { name: 'inner', path: path.join(outer, 'inner') }, { name: 'linked', path: path.join(outer, 'linked') }],
        conf: () => [
          `<VirtualHost *:8101>\n  ServerName outer.localhost\n  DocumentRoot ${outer}/pub\n</VirtualHost>`,
          `<VirtualHost *:8102>\n  ServerName inner.localhost\n  DocumentRoot ${outer}/inner/public\n</VirtualHost>`,
          // Written through the link, as a config would: its folder is linked's, not outer's.
          `<VirtualHost *:8103>\n  ServerName linked.localhost\n  DocumentRoot ${outer}/linked/public\n</VirtualHost>`,
        ].join('\n'),
        // /proc gives a program's folder as its real path.
        ss: () => ['LISTEN 0 511 127.0.0.1:5201 0.0.0.0:* users:(("node",pid=301,fd=20))', 'LISTEN 0 511 127.0.0.1:5202 0.0.0.0:* users:(("node",pid=302,fd=20))'].join('\n'),
        procs: { 301: vite(path.join(outer, 'inner', 'app'), 5201), 302: vite(path.join(tmp, 'l', 'app'), 5202) },
      });
      const groups = await sites.siteGroups(outer);
      const by = Object.fromEntries(groups.map((g) => [g.title, g.links.map((l) => l.title)]));
      expect(by).toEqual({
        outer: ['outer.localhost'],
        inner: ['inner.localhost', 'Vite dev server · port 5201'],
        linked: ['linked.localhost', 'Vite dev server · port 5202'],
      });
      expect(groups[0]).toMatchObject({ title: 'outer', own: true });
      // A session in outer doesn't count its nested projects' servers as its own; each of them does.
      expect((await sites.webPorts(outer)).ports.map((p) => [p.title, p.own])).toEqual([['5201 · inner · Vite dev server', false], ['5202 · linked · Vite dev server', false]]);
      expect((await sites.webPorts(path.join(outer, 'inner'))).ports.find((p) => p.port === 5201)).toMatchObject({ title: '5201 · inner · Vite dev server', own: true });
      expect((await sites.webPorts(path.join(outer, 'linked'))).ports.find((p) => p.port === 5202)).toMatchObject({ title: '5202 · linked · Vite dev server', own: true });
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});

describe('fixture sanity', () => {
  it('the fixture config parses as the tests above expect', () => {
    const v: VHost[] = parseApache([{ file: 'fixture.conf', text: CONF }]);
    expect(v.map((x) => x.port)).toEqual([80, 443, 80, 8090, 7443, 7444, 80, 8081]);
    expect(v[1].dirAliases).toEqual([{ urlPath: '/beta', dir: `${ROOT}/beta/web` }]);
  });
  it('every fixture program the `ss` output names has a command line', () => {
    for (const l of parseSs(SS)) for (const u of l.users) expect(PROCS[u.pid], `pid ${u.pid}`).toBeDefined();
  });
});
