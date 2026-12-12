import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from '../../config.js';

/**
 * Where proof packets and what is gathered for them live: CodeWorks' own state folder, never the project (a session
 * can edit its own project, and a record Claude can rewrite proves less). Folders are made 0700 and checked to be real
 * folders (no links), files are written 0600 without following a link and never over an existing file, and reads refuse links.
 *
 *   <root>/pending/<session>/frames/<n>.jpg, frames.jsonl     the recording, while it is on
 *   <root>/pending/<session>/pictures/<n>.jpg, pictures.jsonl  pictures taken with "Take a picture now"
 *   <root>/packets/<id>/summary.json, index.html, diff.patch, tests.txt, video.mp4
 *
 * Caps: a packet at most PACKET_MAX bytes, all packets together at most TOTAL_MAX (the oldest go first).
 */

export const proofRoot = { dir: path.join(STATE_DIR, 'proof-packets') };
export const PACKET_MAX = 150 * 1024 * 1024;
export const TOTAL_MAX = 1024 * 1024 * 1024;
/** The files a packet may hold, and so the only names its file route serves. */
export const PACKET_FILES = ['summary.json', 'index.html', 'diff.patch', 'tests.txt', 'video.mp4'] as const;
export type PacketFile = (typeof PACKET_FILES)[number];

const ID = /^\d{13}-[0-9a-f]{8}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isPacketId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
export const newPacketId = () => `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

/** A real folder (made 0700 when missing); throws when something else, a link included, is there. */
export function realDir(p: string): string {
  fs.mkdirSync(p, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(p);
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('The proof packet folder is not a plain folder');
  return p;
}

export function pendingDir(session: string, part: 'frames' | 'pictures' | '' = ''): string {
  if (!UUID.test(session)) throw new Error('not a session id');
  realDir(proofRoot.dir);
  realDir(path.join(proofRoot.dir, 'pending'));
  const s = realDir(path.join(proofRoot.dir, 'pending', session));
  return part ? realDir(path.join(s, part)) : s;
}

export const packetsDir = () => { realDir(proofRoot.dir); return realDir(path.join(proofRoot.dir, 'packets')); };
export const packetDir = (id: string) => { if (!isPacketId(id)) throw new Error('not a packet id'); return path.join(packetsDir(), id); };

/** Write a new file (0600), never through a link and never over a file that is there. */
export function writeNew(file: string, data: string | Uint8Array): void {
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeSync(fd, typeof data === 'string' ? Buffer.from(data) : data); } finally { fs.closeSync(fd); }
}

/** Append a line to a file of ours (made 0600), never through a link. */
export function appendLine(file: string, line: string): void {
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeSync(fd, `${line}\n`); } finally { fs.closeSync(fd); }
}

/** A file of ours, read without following a link; null when it isn't a plain file or is over `max` bytes. */
export function readOwn(file: string, max: number): Buffer | null {
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > max) return null;
    return fs.readFileSync(fd);
  } catch { return null; } finally { fs.closeSync(fd); }
}

/** Remove a folder of ours, its contents with it (a link is removed as a link, never followed). */
export function removeDir(p: string): void {
  try { if (fs.lstatSync(p).isSymbolicLink()) { fs.unlinkSync(p); return; } } catch { return; }
  fs.rmSync(p, { recursive: true, force: true });
}

/** The bytes a folder holds (its plain files, one level deep, and the levels under it). */
export function dirBytes(p: string): number {
  let n = 0;
  let names: fs.Dirent[];
  try { names = fs.readdirSync(p, { withFileTypes: true }); } catch { return 0; }
  for (const d of names) {
    const f = path.join(p, d.name);
    if (d.isDirectory()) n += dirBytes(f);
    else if (d.isFile()) { try { n += fs.lstatSync(f).size; } catch { /* gone */ } }
  }
  return n;
}

export interface PacketSummary {
  id: string;
  session: string;
  project: string;
  at: number;
  notVerified: string[];
  runs: Array<{ label: string; kind: string; result: string; at: number; times: number }>;
  changed: number;
  uncommitted: number;
  pictures: number;
  frames: number;
  video: boolean;
  files: PacketFile[];
  bytes: number;
}

/** Every packet's summary, newest first (a session's only, when given). */
export function listPackets(session?: string): PacketSummary[] {
  let ids: string[];
  try { ids = fs.readdirSync(packetsDir()).filter((x) => ID.test(x)); } catch { return []; }
  const out: PacketSummary[] = [];
  for (const id of ids) {
    const raw = readOwn(path.join(packetsDir(), id, 'summary.json'), 1024 * 1024);
    if (!raw) continue;
    try { const s = JSON.parse(raw.toString('utf8')) as PacketSummary; if (s.id === id && (!session || s.session === session)) out.push(s); } catch { /* not ours */ }
  }
  return out.sort((a, b) => b.at - a.at);
}

/** Which project a session's gathered pictures and recording belong to (so Delete project finds them). Written once. */
export function writeMeta(session: string, project: string): void {
  const f = path.join(pendingDir(session), 'meta.json');
  try { fs.lstatSync(f); return; } catch { /* not yet */ }
  try { writeNew(f, JSON.stringify({ project, at: Date.now() })); } catch { /* written meanwhile */ }
}

/** Every session's gathered folder: its session, project (when known), bytes, and when it last changed. */
export function pendingFolders(): Array<{ session: string; project: string | null; bytes: number; changed: number; dir: string }> {
  const base = path.join(proofRoot.dir, 'pending');
  let names: string[];
  try { names = fs.readdirSync(base).filter((x) => UUID.test(x)); } catch { return []; }
  return names.flatMap((session) => {
    const dir = path.join(base, session);
    try {
      const st = fs.lstatSync(dir);
      if (!st.isDirectory()) return [];
      const meta = readOwn(path.join(dir, 'meta.json'), 64 * 1024);
      let project: string | null = null;
      try { project = meta ? String((JSON.parse(meta.toString('utf8')) as { project?: unknown }).project ?? '') || null : null; } catch { project = null; }
      const changed = Math.max(st.mtimeMs, ...['frames.jsonl', 'pictures.jsonl'].map((f) => { try { return fs.lstatSync(path.join(dir, f)).mtimeMs; } catch { return 0; } }));
      return [{ session, project, bytes: dirBytes(dir), changed, dir }];
    } catch { return []; }
  });
}

/** Gathered folders untouched this long, of a session that isn't running, are thrown away (they never became a packet). */
export const PENDING_KEEP_MS = 48 * 3_600_000;
export function prunePending(now: number, running: (session: string) => boolean): number {
  let n = 0;
  for (const p of pendingFolders()) if (now - p.changed > PENDING_KEEP_MS && !running(p.session)) { removeDir(p.dir); n++; }
  return n;
}

/** Keep all packets and gathered folders together under TOTAL_MAX: the oldest packets go first. Returns the ids removed. */
export function capPackets(max = TOTAL_MAX): string[] {
  const all = listPackets();
  let total = all.reduce((n, s) => n + (s.bytes || 0), 0) + pendingFolders().reduce((n, p) => n + p.bytes, 0);
  const gone: string[] = [];
  for (const s of [...all].reverse()) {
    if (total <= max) break;
    removeDir(packetDir(s.id));
    total -= s.bytes || 0;
    gone.push(s.id);
  }
  return gone;
}
