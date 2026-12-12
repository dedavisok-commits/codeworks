// The process systemdSockets.test.ts starts under systemd-socket-activate, which hands over listening sockets as systemd
// does (fds 3 and 4 without close-on-exec, named app and preview, LISTEN_PID/FDS/FDNAMES). It does with them what index.ts
// and the preview proxy do, starts children every way CodeWorks and its libraries do, and reports each step as one JSON
// line on stdout. It closes and exits when the test writes "close" on its stdin.
import { appListenOptions, previewListenFd, systemdSockets } from '../../src/lib/systemdSockets.js';
import Fastify from 'fastify';
import { exec, execFile, execFileSync, fork, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR, HOST, PORT } from '../../src/config.js';
import { startPreviewProxy } from '../../src/services/previewProxy.js';
import type { Ctx } from '../../src/ctx.js';

const say = (o: object) => process.stdout.write(JSON.stringify(o) + '\n');
const target = (pid: number | 'self', fd: number | string) => { try { return fs.readlinkSync(`/proc/${pid}/fd/${fd}`); } catch { return ''; } };
/** Whether fd has close-on-exec: /proc shows it as O_CLOEXEC in the fd's flags. */
const cloexec = (fd: number) => (parseInt(/^flags:\s*(\d+)/m.exec(fs.readFileSync(`/proc/self/fdinfo/${fd}`, 'utf8'))?.[1] ?? '0', 8) & 0o2000000) !== 0;
/** Every fd a running process has, and what it points at. */
const fdsOf = (pid: number) => Object.fromEntries(fs.readdirSync(`/proc/${pid}/fd`).map((fd) => [fd, target(pid, fd)]));

say({ step: 'sockets', sockets: Object.fromEntries(systemdSockets), env: Object.keys(process.env).filter((k) => k.startsWith('LISTEN_')),
  3: target('self', 3), 4: target('self', 4), cloexec: [cloexec(3), cloexec(4)], data: DATA_DIR });

const app = Fastify({ logger: { level: 'info' } });
app.get('/api/health', async () => ({ ok: true, pid: process.pid }));
let listened = false;
app.addHook('onListen', async () => { listened = true; });
// With the same calls as index.ts (the app socket) and plugins.ts (the preview proxy's).
const address = await app.listen(appListenOptions(systemdSockets, HOST, PORT));
say({ step: 'app', address, addresses: app.addresses(), listened });

const ctx = { auth: { getSession: () => null, onLoginsChanged: () => () => undefined } } as unknown as Ctx; // signed out: every request gets the sign-in page
const preview = await startPreviewProxy(ctx, { fd: previewListenFd(systemdSockets) });
say({ step: 'preview', address: preview.server.address() });

/** Start a child that stays running, read every fd it has once it is running its program, then end it. */
async function held(start: () => ChildProcess): Promise<Record<string, string>> {
  const c = start();
  await new Promise((r) => c.once('spawn', r)); // after exec: what the program itself was given
  const fds = fdsOf(c.pid!);
  c.kill();
  return fds;
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-listenfds-'));
const forkScript = path.join(tmp, 'fork-child.mjs');
fs.writeFileSync(forkScript, 'setTimeout(() => undefined, 30_000);\n');

const children = {
  spawn: await held(() => spawn('sleep', ['30'])),
  spawnInherit: await held(() => spawn('sleep', ['30'], { stdio: 'inherit' })),
  spawnIgnore: await held(() => spawn('sleep', ['30'], { stdio: ['ignore', 'ignore', 'ignore', 'ignore', 'ignore'] })),
  detached: await held(() => spawn('sleep', ['30'], { detached: true, stdio: 'ignore' })), // a daemon, like the tmux server
  playwright: await held(() => spawn('sleep', ['30'], { stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] })), // its browser pipes on 3 and 4
  execFile: await held(() => execFile('sleep', ['30'], () => undefined)),
  exec: await held(() => exec('sleep 30', () => undefined)),
  fork: await held(() => fork(forkScript, [], { execArgv: [] })),
  // A synchronous child is read from inside: its parent waits while it runs. The shell lists its own fds with ls (`; true`
  // keeps it from becoming ls itself, whose fds would include the folder it reads).
  sync: Object.fromEntries([...execFileSync('sh', ['-c', 'ls -l /proc/$$/fd; true']).toString().matchAll(/ (\d+) -> (.*)$/gm)].map((m) => [m[1], m[2]])),
};
say({ step: 'children', children });
fs.rmSync(tmp, { recursive: true, force: true });

process.stdin.setEncoding('utf8');
process.stdin.on('data', async (d: string) => {
  if (!d.includes('close')) return;
  await app.close();
  await preview.close();
  say({ step: 'closed' });
  process.exit(0);
});
process.stdin.on('end', () => process.exit(1));
