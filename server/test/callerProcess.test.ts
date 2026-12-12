import { describe, it, expect } from 'vitest';
import net from 'node:net';
import { spawn } from 'node:child_process';
import type { SessionView } from '../src/lib/state.js';
import {
  NOT_MAPPED, NOT_THIS_SESSION, NO_PANE, childrenOfProc, holdsSocket, makeCallerCheck, peerInodeFromProc, socketInode, treeOf,
} from '../src/services/callerProcess.js';
import { procStart } from '../src/services/sessions.js';

// Which session really made a bridge call (services/callerProcess.ts): the connection's peer socket -> is it held by a
// process in the claimed session's Claude pane's process tree?

/** A pretend process table: pid -> children. Two sessions' panes, 100 and 200, each with Claude's tools under them. */
const children: Record<number, number[]> = { 1: [100, 200, 300], 100: [101], 101: [102], 200: [201] };
const childrenOf = (pid: number) => children[pid] ?? [];
/** Which pretend process holds which socket. */
const sockets: Record<string, number> = { s102: 102, s201: 201, s300: 300 };
const holds = (pid: number, inode: string) => sockets[inode] === pid;
const view = (id: string, tmux: string) => ({ id, tmux }) as unknown as SessionView;
const req = (inode: string) => ({ socket: { remoteAddress: '127.0.0.1', remotePort: 1, localPort: 7600, inode } });
const peerInode = (r: { socket: unknown }) => ((r.socket as { inode: string }).inode === 'none' ? null : (r.socket as { inode: string }).inode);

describe('treeOf', () => {
  it('is the process and everything under it, and ends on a loop', () => {
    expect(treeOf(100, childrenOf)).toEqual([100, 101, 102]);
    expect(treeOf(200, childrenOf)).toEqual([200, 201]);
    expect(treeOf(5, (p) => (p === 5 ? [6] : [5]))).toEqual([5, 6]);
  });
});

describe('makeCallerCheck', () => {
  const panes: Record<string, number> = { 'cw-a-1': 100, 'cw-b-1': 200 };
  const check = makeCallerCheck({ peerInode, childrenOf, holds, panePid: async (v) => panes[v.tmux ?? ''] });

  it("passes a call from the session's own process tree", async () => {
    expect(await check(req('s102'), view('a', 'cw-a-1'))).toBeNull();
    expect(await check(req('s201'), view('b', 'cw-b-1'))).toBeNull();
  });

  it("refuses another session's id claimed from a different process tree", async () => {
    expect(await check(req('s201'), view('a', 'cw-a-1'))).toBe(NOT_THIS_SESSION);
    expect(await check(req('s300'), view('a', 'cw-a-1'))).toBe(NOT_THIS_SESSION);
  });

  it("refuses a peer whose socket it can't find, and a session with no pane", async () => {
    expect(await check(req('none'), view('a', 'cw-a-1'))).toBe(NOT_MAPPED);
    expect(await check(req('s102'), view('c', 'cw-gone-1'))).toBe(NO_PANE);
  });

  it("keeps a pane's pid briefly, and looks it up again once before refusing", async () => {
    let now = 0;
    let pane = 100;
    let n = 0;
    const c = makeCallerCheck({ peerInode, childrenOf, holds, panePid: async () => { n++; return pane; } }, { cacheMs: 1000, clock: () => now });
    expect(await c(req('s102'), view('a', 'cw-a-1'))).toBeNull();
    expect(await c(req('s102'), view('a', 'cw-a-1'))).toBeNull();
    expect(n).toBe(1);
    // The pane was restarted (its process is now 200): the kept pid fails, the fresh one passes.
    pane = 200;
    expect(await c(req('s201'), view('a', 'cw-a-1'))).toBeNull();
    expect(n).toBe(2);
    now = 1000;
    await c(req('s201'), view('a', 'cw-a-1'));
    expect(n).toBe(3);
    // A session that moved to another pane is looked up again.
    await c(req('s201'), view('a', 'cw-a-2'));
    expect(n).toBe(4);
  });
});

describe('reading /proc', () => {
  it('finds the socket whose local and remote ports match, and only one', () => {
    const head = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode';
    const tcp = [head,
      '   0: 0100007F:1DB0 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 11111 1 0 20 4 30 10 -1',
      '   1: 0100007F:C350 0100007F:1DB0 01 00000000:00000000 00:00000000 00000000  1000        0 22222 1 0 20 4 30 10 -1',
    ].join('\n');
    // 0x1DB0 = 7600, 0xC350 = 50000: the caller's end has local port 50000 and remote port 7600.
    expect(socketInode([tcp], 50000, 7600)).toBe('22222');
    expect(socketInode([tcp], 50001, 7600)).toBeNull();
    const tcp6 = [head, '   0: 0000000000000000FFFF00000100007F:C351 0000000000000000FFFF00000100007F:1DB0 01 00000000:00000000 00:00000000 00000000  1000        0 33333 1 0 20 4 30 10 -1'].join('\n');
    expect(socketInode([tcp, tcp6], 50001, 7600)).toBe('33333');
  });

  it("finds a real loopback connection's socket in the process that made it, and a child's in the child", async () => {
    const server = net.createServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as net.AddressInfo).port;
    const accepted = new Promise<net.Socket>((r) => server.once('connection', r));
    const client = net.connect(port, '127.0.0.1');
    const s = await accepted;
    try {
      const inode = peerInodeFromProc({ socket: { remoteAddress: s.remoteAddress, remotePort: s.remotePort, localPort: s.localPort } });
      expect(inode).toMatch(/^\d+$/);
      expect(holdsSocket(process.pid, inode!)).toBe(true);
      // Not a loopback peer, or no ports: not found.
      expect(peerInodeFromProc({ socket: { remoteAddress: '192.168.200.103', remotePort: s.remotePort, localPort: s.localPort } })).toBeNull();
      expect(peerInodeFromProc({ socket: {} })).toBeNull();
    } finally { client.destroy(); s.destroy(); }

    const accepted2 = new Promise<net.Socket>((r) => server.once('connection', r));
    const child = spawn(process.execPath, ['-e', `const c = require('net').connect(${port}, '127.0.0.1'); setTimeout(() => c.destroy(), 5000);`], { stdio: 'ignore' });
    const s2 = await accepted2;
    try {
      const inode = peerInodeFromProc({ socket: { remoteAddress: s2.remoteAddress, remotePort: s2.remotePort, localPort: s2.localPort } })!;
      expect(childrenOfProc(process.pid)).toContain(child.pid);
      expect(holdsSocket(child.pid!, inode)).toBe(true);
      expect(holdsSocket(process.pid, inode)).toBe(false);
      // The whole check, with this process standing for the pane: the child's call passes, and from another tree it doesn't.
      const real = makeCallerCheck({ peerInode: (r) => peerInodeFromProc(r), childrenOf: (p) => childrenOfProc(p), holds: (p, i) => holdsSocket(p, i), panePid: async () => process.pid });
      const r2 = { socket: { remoteAddress: s2.remoteAddress, remotePort: s2.remotePort, localPort: s2.localPort } };
      expect(await real(r2, view('x', 'cw-x-1'))).toBeNull();
      const sleeper = spawn('sleep', ['10'], { stdio: 'ignore' });
      try {
        const other = makeCallerCheck({ peerInode: (r) => peerInodeFromProc(r), childrenOf: (p) => childrenOfProc(p), holds: (p, i) => holdsSocket(p, i), panePid: async () => sleeper.pid });
        expect(await other(r2, view('x', 'cw-x-1'))).toBe(NOT_THIS_SESSION);
      } finally { sleeper.kill(); }
    } finally { s2.destroy(); child.kill(); server.close(); }
  });

  it("reads a process's start time", () => {
    expect(procStart(process.pid)).toMatch(/^\d+$/);
    expect(procStart(process.pid)).toBe(procStart(process.pid));
    expect(procStart(2 ** 30)).toBe('');
  });
});

describe("Sessions.panePidOf: the pane CodeWorks started Claude in, never the active one", () => {
  it('uses the recorded (or first) pane by id, and refuses a pane whose process changed', async () => {
    const { makeCtx } = await import('./testctx.js');
    const t = makeCtx([]);
    try {
      const sessions = t.ctx.sessions as unknown as { tmux: unknown; claudePanes: Map<string, { paneId: string; pid: number; start: string }>; panePidOf(v: SessionView): Promise<number | undefined> };
      const helper = spawn('sleep', ['10'], { stdio: 'ignore' });
      // The session's panes: %5 (Claude, this process) and %9 (a pane split off later, which tmux now calls active).
      let first = { id: '%5', pid: process.pid };
      const calls: string[][] = [];
      sessions.tmux = {
        tmux: async (args: string[]) => {
          calls.push(args);
          if (args[0] === 'list-panes') return `%9 ${helper.pid}\n${first.id} ${first.pid}\n`;
          if (args[0] === 'display-message' && args[3] === first.id) return `${first.pid} cw-p-1\n`;
          if (args[0] === 'display-message' && args[3] === '%9') return `${helper.pid} cw-p-1\n`;
          throw new Error('no such pane');
        },
      };
      try {
        const v = { id: 'p', tmux: 'cw-p-1' } as unknown as SessionView;
        expect(await sessions.panePidOf(v)).toBe(process.pid);
        expect(sessions.claudePanes.get('cw-p-1')!.paneId).toBe('%5');
        // Never the active pane: no call targets the session's current window.
        expect(calls.some((c) => c.includes('=cw-p-1:'))).toBe(false);
        // A recorded pane whose process start time is not the one recorded (a reused pid): refused, and forgotten.
        sessions.claudePanes.set('cw-p-1', { paneId: '%5', pid: process.pid, start: '1' });
        expect(await sessions.panePidOf(v)).toBeUndefined();
        expect(sessions.claudePanes.has('cw-p-1')).toBe(false);
        // The pane now runs another process than the one recorded: refused.
        await sessions.panePidOf(v);
        first = { id: '%5', pid: helper.pid! };
        expect(await sessions.panePidOf(v)).toBeUndefined();
        // A recorded pane that still runs its process passes, whichever pane it is.
        first = { id: '%5', pid: process.pid };
        sessions.claudePanes.set('cw-p-1', { paneId: '%9', pid: helper.pid!, start: procStart(helper.pid!) });
        expect(await sessions.panePidOf(v)).toBe(helper.pid);
        // A pane that belongs to another session than the one claimed: refused.
        expect(await sessions.panePidOf({ id: 'q', tmux: 'cw-q-1' } as unknown as SessionView)).toBeUndefined();
      } finally { helper.kill(); }
    } finally { await t.cleanup(); }
  });
});
