import fs from 'node:fs';
import { childrenOfProc } from '../../services/callerProcess.js';
import { maskSecrets } from '../../services/control/box.js';

/**
 * A session's programs, read from /proc: the tree under the session's terminal process, with each program's state,
 * CPU time, memory, input/output counts and command. Only the tree under the session's own pane is looked into, never every
 * process on the box; at most MAX_NODES are read. `proc` is the /proc folder (a test gives a fake one).
 */
export const MAX_NODES = 300;
/** Clock ticks per second on Linux (USER_HZ is fixed at 100 for /proc's tick counts). */
export const HZ = 100;
const CMD_MAX = 240;

export type NodeKind = 'terminal' | 'program' | 'tool';

export interface ProcNode {
  pid: number;
  ppid: number;
  /** The start time from /proc/<pid>/stat (clock ticks since boot): with the pid, it names one process for good. */
  start: string;
  comm: string;
  /** The command line, secrets masked, cut. */
  cmd: string;
  state: string;
  /** The user id, only when the real, effective, saved and filesystem ids are all the same; null when they differ or aren't read. */
  uid: number | null;
  /** The whole command line as it is, for the checks that must see all of it (a desk's name after `claude -p`). Never sent to a browser. */
  args: string;
  /** True when the command line was longer than CodeWorks reads (MAX_CMDLINE): `args` is then only its start, and stop.ts refuses to stop it. */
  argsCut?: boolean;
  /** Where the program's working folder is (readlink /proc/<pid>/cwd), or null. Never sent to a browser. */
  cwd: string | null;
  rssKb: number | null;
  /** utime + stime in clock ticks. */
  ticks: number;
  rchar: number | null;
  wchar: number | null;
  /** Seconds the program has run. */
  elapsedSec: number;
  kind: NodeKind;
}

/** Programs that look like one of Claude's own tools (connectors, plugin monitors, language servers): stopping one drops that tool. */
const TOOL_RE = /(?:^|[\s/])(?:mcp[-_.]|[\w@./-]*-mcp(?:-|\b)|@modelcontextprotocol|[\w-]*language-server|pyright|rust-analyzer|gopls|clangd)|\.claude\/plugins|\bmcp-server/i;

export const kindOf = (cmd: string, isRoot: boolean): NodeKind => (isRoot ? 'terminal' : TOOL_RE.test(cmd) ? 'tool' : 'program');

/**
 * Arguments that carry a secret in a form maskSecrets doesn't know: the prompt after `claude -p` / `--print`, and the value after
 * openssl's -k, -pass, -passin, -passout or -pw. The input is already cut to 1000 characters.
 */
export function maskArgs(cmd: string): string {
  return cmd
    .replace(/(\bclaude\b[^\n]{0,400}?\s(?:-p|--print)\b)\s[^\n]*$/, '$1 ••••')
    .replace(/(\bopenssl\b[^\n]{0,400}?\s-(?:k|pass|passin|passout|pw)(?:\s+|=))\S+/g, '$1••••');
}

/** More than Linux lets one command line be by default (2 MB), so `args` is the whole line; a longer one is marked cut. */
export const MAX_CMDLINE = 4 * 1024 * 1024;
const read = (p: string, max = 64 * 1024): string | null => { try { return fs.readFileSync(p, 'utf8').slice(0, max); } catch { return null; } };

/** One buffer for every read (reads are synchronous): 64 KB, grown only while a line fills it (never past MAX_CMDLINE + 1), then back to 64 KB. */
const START_BUF = 64 * 1024;
let readBuf = Buffer.alloc(START_BUF);

/** At most `max` bytes of a file, read no further, and whether there was more. Null when it can't be read. */
function readCapped(p: string, max: number): { text: string; cut: boolean } | null {
  let fd: number;
  try { fd = fs.openSync(p, 'r'); } catch { return null; }
  try {
    let got = 0;
    for (;;) {
      if (got === readBuf.length) {
        if (readBuf.length > max) break;
        const bigger = Buffer.alloc(Math.min(readBuf.length * 2, max + 1));
        readBuf.copy(bigger, 0, 0, got);
        readBuf = bigger;
      }
      const n = fs.readSync(fd, readBuf, got, readBuf.length - got, null);
      if (n <= 0) break;
      got += n;
    }
    return { text: readBuf.subarray(0, Math.min(got, max)).toString('utf8'), cut: got > max };
  } catch { return null; } finally {
    try { fs.closeSync(fd); } catch { /* already gone */ }
    // A long line grew the buffer: back to 64 KB, so one long line never keeps megabytes held.
    if (readBuf.length > START_BUF) readBuf = Buffer.alloc(START_BUF);
  }
}

export function uptimeSec(proc = '/proc'): number {
  const t = read(`${proc}/uptime`, 256);
  const v = t ? Number(t.split(' ')[0]) : NaN;
  return Number.isFinite(v) ? v : 0;
}

/** One process, or null when it is gone or unreadable. */
export function readNode(pid: number, isRoot: boolean, up: number, proc = '/proc'): ProcNode | null {
  const stat = read(`${proc}/${pid}/stat`, 4096);
  if (!stat) return null;
  const close = stat.lastIndexOf(')');
  const open = stat.indexOf('(');
  if (close < 0 || open < 0) return null;
  const comm = stat.slice(open + 1, close).slice(0, 40);
  const f = stat.slice(close + 2).split(' ');
  const state = f[0] ?? '?';
  const ppid = Number(f[1]);
  const ticks = Number(f[11]) + Number(f[12]);
  const start = f[19] ?? '';
  if (!start || !Number.isFinite(ppid) || !Number.isFinite(ticks)) return null;
  const status = read(`${proc}/${pid}/status`, 8192) ?? '';
  const ids = /^Uid:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/m.exec(status);
  const uid = ids && ids[1] === ids[2] && ids[2] === ids[3] && ids[3] === ids[4] ? ids[1] : undefined;
  let cwd: string | null = null;
  try { cwd = fs.readlinkSync(`${proc}/${pid}/cwd`).slice(0, 500); } catch { /* not readable */ }
  const rss = /^VmRSS:\s+(\d+) kB/m.exec(status)?.[1];
  const io = read(`${proc}/${pid}/io`, 1024);
  const num = (re: RegExp) => { const m = io ? re.exec(io) : null; return m ? Number(m[1]) : null; };
  // The whole command line (Linux's usual limit for one is 2 MB): the stop checks read all of it; only the shown `cmd` is cut.
  // A line past MAX_CMDLINE is never taken as whole: it is marked cut, and the stop checks then refuse it.
  const line = readCapped(`${proc}/${pid}/cmdline`, MAX_CMDLINE);
  const raw = (line?.text ?? '').split('\0').filter(Boolean).join(' ');
  const cmd = maskArgs(maskSecrets(raw.slice(0, 1000))).slice(0, CMD_MAX) || `[${comm}]`;
  return {
    pid, ppid, start, comm, cmd, args: raw, ...(line?.cut ? { argsCut: true } : {}), state, uid: uid !== undefined ? Number(uid) : null, cwd, rssKb: rss ? Number(rss) : null, ticks,
    rchar: num(/^rchar:\s+(\d+)/m), wchar: num(/^wchar:\s+(\d+)/m),
    elapsedSec: Math.max(0, Math.round(up - Number(start) / HZ)),
    kind: kindOf(cmd, isRoot),
  };
}

/** The tree under `root` (root first), read now. Unreadable processes are left out. */
export function readTree(root: number, proc = '/proc'): ProcNode[] {
  const up = uptimeSec(proc);
  const seen = new Set<number>([root]);
  const queue = [root];
  const out: ProcNode[] = [];
  for (let i = 0; i < queue.length && out.length < MAX_NODES; i++) {
    const n = readNode(queue[i], i === 0, up, proc);
    if (!n) continue;
    out.push(n);
    for (const c of childrenOfProc(queue[i], proc)) if (!seen.has(c) && queue.length < MAX_NODES * 2) { seen.add(c); queue.push(c); }
  }
  return out;
}
