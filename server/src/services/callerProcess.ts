import fs from 'node:fs';
import type { SessionView } from '../lib/state.js';
import { cameViaApache, peerRowFromProc, socketRow } from '../lib/viaApache.js';

/**
 * Which session really made a call. Each session has its own key (services/sessionKeys.ts), but every
 * session runs as the same user, so a process that sets out to can read another session's key file. For a call that
 * hands out a session's own data (editor_state: what its project's Code window shows), CodeWorks checks the claim
 * against the call itself: the TCP connection's other end, on this box, is a socket some process holds, and that
 * process must be the claimed session's Claude pane process (the pane
 * CodeWorks started Claude in, recorded by id with its pid and start time: Sessions.panePidOf) or run under it.
 *
 *   connection's peer port -> /proc/net/tcp (+ tcp6): the peer socket's inode -> the pane process and its descendants
 *   (/proc/<pid>/task/<tid>/children, recursively): does one of them hold that socket (/proc/<pid>/fd)?
 *
 * Only the pane's own process tree is looked into, never every process on the box. It fails closed: a peer whose socket
 * can't be found, a session whose pane can't be found, or a socket no process of that tree holds is refused. Linux only
 * (it reads /proc); a session on another box is refused before this. Only the editor_state route uses it so far; it is
 * the pattern for any other hook-key route that hands out one session's data.
 */

/** The bits of a request this needs: the connection's two ports and the peer's address. */
export interface PeerOf { socket: { remoteAddress?: string; remotePort?: number; localPort?: number } }

/** What the check reads from the system; tests give their own. */
export interface ProcDeps {
  /** The inode of the socket at the other end of this connection, or null when it can't be found. */
  peerInode(req: PeerOf): string | null;
  /** A process's children (all its threads'). */
  childrenOf(pid: number): number[];
  /** True when the process holds the socket with this inode. */
  holds(pid: number, inode: string): boolean;
  /** The pid of the claimed session's Claude pane process on this box, or undefined. */
  panePid(v: SessionView): Promise<number | undefined>;
}

/** Null when the call comes from the session's own processes, else the refusal in plain words. */
export type CallerCheck = (req: PeerOf, v: SessionView) => Promise<string | null>;

export const NOT_MAPPED = "CodeWorks couldn't tell which program on this server made this call, so it can't be sure it came from this session. Nothing was read.";
export const NOT_THIS_SESSION = "This call didn't come from this session's own programs (it came from another session, or from a program that isn't part of this session), so nothing was read.";
export const NO_PANE = "CodeWorks couldn't find this session's terminal on this server, so it can't check that the call came from it. Nothing was read.";

/** At most this many processes of a pane's tree are looked into. */
const MAX_TREE = 2000;

/** The process and every process under it (breadth first, at most MAX_TREE). */
export function treeOf(root: number, childrenOf: (pid: number) => number[]): number[] {
  const seen = new Set<number>([root]);
  const out = [root];
  for (let i = 0; i < out.length && out.length < MAX_TREE; i++) {
    for (const c of childrenOf(out[i])) if (!seen.has(c) && out.length < MAX_TREE) { seen.add(c); out.push(c); }
  }
  return out;
}

/**
 * The check, from its parts. A pane's pid is kept for a few seconds (a tmux call per tool call would be wasteful); when
 * the call isn't from the kept pane's tree, the pane is looked up once more before refusing (it may have been restarted).
 */
export function makeCallerCheck(deps: ProcDeps, opts: { cacheMs?: number; clock?: () => number } = {}): CallerCheck {
  const cacheMs = opts.cacheMs ?? 10_000;
  const clock = opts.clock ?? Date.now;
  const panes = new Map<string, { tmux: string; pid: number; at: number }>();
  const paneOf = async (v: SessionView, fresh: boolean): Promise<number | undefined> => {
    const now = clock();
    const kept = panes.get(v.id);
    if (!fresh && kept && kept.tmux === v.tmux && now - kept.at < cacheMs) return kept.pid;
    const p = await deps.panePid(v);
    if (p === undefined) { panes.delete(v.id); return undefined; }
    panes.set(v.id, { tmux: v.tmux ?? '', pid: p, at: now });
    return p;
  };
  const fromTree = (root: number, inode: string) => treeOf(root, deps.childrenOf).some((pid) => deps.holds(pid, inode));
  return async (req, v) => {
    const inode = deps.peerInode(req);
    if (inode === null) return NOT_MAPPED;
    const cached = panes.has(v.id);
    let pane = await paneOf(v, false);
    if (pane === undefined) return NO_PANE;
    if (fromTree(pane, inode)) return null;
    if (!cached) return NOT_THIS_SESSION;
    pane = await paneOf(v, true);
    if (pane === undefined) return NO_PANE;
    return fromTree(pane, inode) ? null : NOT_THIS_SESSION;
  };
}

// ---- reading /proc -------------------------------------------------------------------------------------------------


/** The inode of the socket whose local port is `port` and whose remote port is `peerOf`; see socketRow (lib/viaApache.ts). */
export function socketInode(tables: string[], port: number, peerOf: number): string | null {
  return socketRow(tables, port, peerOf)?.inode ?? null;
}

/** The inode of the socket at the other end of a loopback connection to this server, from /proc/net. */
export function peerInodeFromProc(req: PeerOf, proc = '/proc'): string | null {
  return peerRowFromProc(req, proc)?.inode ?? null;
}

/** A process's children, from /proc/<pid>/task/<tid>/children (every thread's). */
export function childrenOfProc(pid: number, proc = '/proc'): number[] {
  const out: number[] = [];
  let tids: string[];
  try { tids = fs.readdirSync(`${proc}/${pid}/task`); } catch { return out; }
  for (const t of tids) {
    let text: string;
    try { text = fs.readFileSync(`${proc}/${pid}/task/${t}/children`, 'utf8'); } catch { continue; }
    for (const c of text.split(/\s+/)) if (/^\d+$/.test(c)) out.push(Number(c));
  }
  return out;
}

/** True when the process has the socket with this inode open (/proc/<pid>/fd; only processes this user may look into). */
export function holdsSocket(pid: number, inode: string, proc = '/proc'): boolean {
  const want = `socket:[${inode}]`;
  let fds: string[];
  try { fds = fs.readdirSync(`${proc}/${pid}/fd`); } catch { return false; }
  for (const fd of fds) {
    try { if (fs.readlinkSync(`${proc}/${pid}/fd/${fd}`) === want) return true; } catch { /* closed meanwhile */ }
  }
  return false;
}

/** A session on this box whose own programs made a call: its tmux name and session id. */
export interface CallingPane { tmux: string; id: string }
/** A running pane to look in: its name, its session, and the pid of its Claude process (undefined when it can't be found). */
export interface PaneToSearch extends CallingPane { pid(): Promise<number | undefined> }
/** What the search reads from the system; tests give their own. */
export type PaneSearchDeps = Pick<ProcDeps, 'peerInode' | 'childrenOf' | 'holds'> & {
  /**
   * Whether the other end of the connection is Apache's (lib/viaApache.ts). A header such as X-Forwarded-For counts only when it
   * is: any program on this server can put one on its own request. Absent: the header is believed (older tests).
   */
  viaApache?(req: PeerOf): boolean;
};
/** A request as the search sees it: its connection, and its headers (a request Apache relayed has X-Forwarded-For). */
export type DirectReq = PeerOf & { headers?: Record<string, unknown> };

/**
 * Which running session on this box made a request, when it made it itself: the connection's other end is held by a
 * process of that session's pane (the same walk as the check above, over every running pane, since here nobody claims a
 * session). Used for "who started this session?" and "was that the owner typing?" (services/helperEnd.ts).
 *
 * Null means it can't be told, and the caller then treats the request as the owner's: a request Apache relayed (a browser, on
 * any device, or a program that goes through Apache's address), a process that has left its pane's tree, a call from
 * outside CodeWorks' sessions, or any failure to read /proc.
 */
export async function findCallingPane(req: DirectReq, panes: PaneToSearch[], deps: PaneSearchDeps): Promise<CallingPane | null> {
  // A request Apache relayed is a browser's. The header alone proves nothing (a session's own curl can add it), so it counts only
  // when the connection's other end is Apache's; otherwise it is ignored and the search goes on.
  if ((req.headers?.['x-forwarded-for'] !== undefined || req.headers?.['x-forwarded-host'] !== undefined) && (!deps.viaApache || deps.viaApache(req))) return null;
  const inode = deps.peerInode(req);
  if (inode === null) return null;
  for (const p of panes) {
    const pid = await p.pid();
    if (pid === undefined) continue;
    if (treeOf(pid, deps.childrenOf).some((x) => deps.holds(x, inode))) return { tmux: p.tmux, id: p.id };
  }
  return null;
}

let paneOverride: ((req: DirectReq) => Promise<CallingPane | null>) | null = null;
/** Tests: say which pane a request comes from (null puts the real search back). */
export function setCallingPane(f: ((req: DirectReq) => Promise<CallingPane | null>) | null): void { paneOverride = f; }

/** findCallingPane on this CodeWorks' running panes, read from /proc. It never throws: a failure means it can't be told. */
export async function callingPaneOf(sessions: { panesToSearch(): PaneToSearch[] }, req: DirectReq): Promise<CallingPane | null> {
  if (paneOverride) return await paneOverride(req);
  try {
    return await findCallingPane(req, sessions.panesToSearch(), { peerInode: (r) => peerInodeFromProc(r), childrenOf: (pid) => childrenOfProc(pid), holds: (pid, inode) => holdsSocket(pid, inode), viaApache: (r) => cameViaApache(r) });
  } catch { return null; }
}

let override: CallerCheck | null = null;
/** Tests: put a check of their own in place (null puts the real one back). */
export function setCallerCheck(c: CallerCheck | null): void { override = c; }

const real = new WeakMap<object, CallerCheck>();
/** The check for this CodeWorks: /proc, and the session's pane from its tmux (Sessions.panePidOf). */
export function callerCheckOf(sessions: { panePidOf(v: SessionView): Promise<number | undefined> }): CallerCheck {
  if (override) return override;
  let c = real.get(sessions);
  if (!c) {
    c = makeCallerCheck({ peerInode: (req) => peerInodeFromProc(req), childrenOf: (pid) => childrenOfProc(pid), holds: (pid, inode) => holdsSocket(pid, inode), panePid: (v) => sessions.panePidOf(v) });
    real.set(sessions, c);
  }
  return c;
}
