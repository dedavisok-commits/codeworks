import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { keepCodeworksPrivate } from './privateFolder.js';

/**
 * Version history for Design boards, so a board edit (by the owner, by a Claude session, by a restore) never loses work.
 * Versions live in <project>/.codeworks/board-history/<name>/<id>.excalidraw, outside docs/design (git-tracked
 * project content). id = <UTC yyyymmddThhmmssmmmZ>-<first 8 hex of sha1>, so ids sort by time.
 */

/** Same rule as the boards route (kept here so this module does not import the route). */
const NAME_RE = /^[a-z0-9][a-z0-9 _-]{0,60}$/i;
const ID_RE = /^(\d{8}T\d{9}Z)-([0-9a-f]{8})$/;
const EXT = '.excalidraw';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const MAX_VERSIONS = 500;

export interface VersionInfo { id: string; ts: number; bytes: number; elements: number | null; hash: string }

export class BoardHistoryError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) { super(message); this.statusCode = statusCode; }
}

const sha1 = (buf: Buffer | string) => crypto.createHash('sha1').update(buf).digest('hex');

function idFor(ts: number, hash: string): string {
  return new Date(ts).toISOString().replace(/[-:.]/g, '') + '-' + hash.slice(0, 8); // 20261010T153012123Z-1a2b3c4d
}
function tsOf(id: string): number {
  const m = ID_RE.exec(id);
  if (!m) return NaN;
  const s = m[1];
  return Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(9, 11), +s.slice(11, 13), +s.slice(13, 15), +s.slice(15, 18));
}

/**
 * <project>/.codeworks/board-history/<name>, or null when it does not exist and create is false. Refuses a symlink at
 * any of the three levels (no escape, no redirect into another project) and anything resolving outside the project.
 */
function historyDir(project: string, name: string, create: boolean): string | null {
  if (typeof name !== 'string' || !NAME_RE.test(name)) throw new BoardHistoryError('Invalid board name');
  let realProject: string;
  try { realProject = fs.realpathSync(project); } catch { throw new BoardHistoryError('Project folder not found'); }
  let dir = realProject;
  for (const seg of ['.codeworks', 'board-history', name]) {
    dir = path.join(dir, seg);
    let st: fs.Stats | null = null;
    try { st = fs.lstatSync(dir); } catch { /* missing */ }
    if (st?.isSymbolicLink()) throw new BoardHistoryError(`${path.relative(realProject, dir)} is a symlink; board history refuses to follow it`);
    if (st && !st.isDirectory()) throw new BoardHistoryError(`${path.relative(realProject, dir)} is not a folder`);
    if (!st) {
      if (!create) return null;
      fs.mkdirSync(dir, { mode: 0o755 });
    }
  }
  if (!fs.realpathSync(dir).startsWith(realProject + path.sep)) throw new BoardHistoryError('Board history resolves outside the project');
  // About to be written into: readable only by the owner's account (lib/privateFolder.ts; a LEAVE_AS_IS project's left as it is).
  if (create) keepCodeworksPrivate(path.join(realProject, '.codeworks'), ['board-history', name]);
  return dir;
}

/** Version ids in a history folder, newest first. Files that are not ours are ignored (never listed, never pruned). */
function ids(dir: string): string[] {
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter((f) => f.endsWith(EXT) && ID_RE.test(f.slice(0, -EXT.length))).map((f) => f.slice(0, -EXT.length)).sort().reverse();
}

/** Parsed facts per version file, keyed by path and invalidated by mtime/size: listing does not re-parse 500 files each time. */
const meta = new Map<string, { mtimeMs: number; size: number; elements: number | null; hash: string }>();
function countElements(buf: Buffer): number | null {
  try {
    const els = (JSON.parse(buf.toString('utf8')) as { elements?: unknown[] }).elements;
    // Count what the board shows: Excalidraw keeps deleted elements in the array with isDeleted set.
    if (Array.isArray(els)) return els.filter((e) => !(e && typeof e === 'object' && (e as { isDeleted?: boolean }).isDeleted)).length;
  } catch { /* not JSON: still a version (it was on disk), just no count */ }
  return null;
}
function remember(file: string, st: fs.Stats, buf: Buffer, hash = sha1(buf)) {
  const m = { mtimeMs: st.mtimeMs, size: st.size, elements: countElements(buf), hash };
  meta.set(file, m);
  return m;
}
/** The cached facts when they are still valid; undefined = must read the file; null = not a regular file. */
function cachedMeta(file: string): { st: fs.Stats; m?: { size: number; elements: number | null; hash: string } } | null {
  let st: fs.Stats;
  try { st = fs.lstatSync(file); } catch { return null; }
  if (!st.isFile()) return null;
  const hit = meta.get(file);
  return { st, m: hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size ? hit : undefined };
}
function metaOf(file: string): { size: number; elements: number | null; hash: string } | null {
  const c = cachedMeta(file);
  if (!c) return null;
  return c.m ?? remember(file, c.st, fs.readFileSync(file));
}

/**
 * Store content as a new version unless it is identical to the newest stored one, then prune.
 * Returns the new version id, or null when it was a duplicate.
 */
export function record(project: string, name: string, content: string | Buffer, now = Date.now()): string | null {
  const dir = historyDir(project, name, true)!;
  const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
  const hash = sha1(buf);
  const existing = ids(dir);
  const newest = existing[0];
  if (newest && newest.endsWith('-' + hash.slice(0, 8)) && metaOf(path.join(dir, newest + EXT))?.hash === hash) return null;
  // Ids must sort after the newest one even if the clock stepped back or two records share a millisecond.
  const ts = newest ? Math.max(now, tsOf(newest) + 1) : now;
  const id = idFor(ts, hash);
  const file = path.join(dir, id + EXT);
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, buf, { mode: 0o644 });
  try { fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  try { remember(file, fs.lstatSync(file), buf, hash); } catch { /* listed (and counted) later instead */ }
  pruneDir(dir, now);
  return id;
}

/** Versions newest first. A board with no history (or a deleted board's kept history) lists what is there. */
export function list(project: string, name: string): VersionInfo[] {
  const dir = historyDir(project, name, false);
  if (!dir) return [];
  return ids(dir).flatMap((id) => {
    const m = metaOf(path.join(dir, id + EXT));
    return m ? [{ id, ts: tsOf(id), bytes: m.size, elements: m.elements, hash: m.hash }] : [];
  });
}

/**
 * list() for the route: versions the server has not seen since it started are read one at a time with a pause in
 * between, so opening History on a board with hundreds of big versions does not stall CodeWorks.
 */
export async function listAsync(project: string, name: string): Promise<VersionInfo[]> {
  const dir = historyDir(project, name, false);
  if (!dir) return [];
  const out: VersionInfo[] = [];
  for (const id of ids(dir)) {
    const file = path.join(dir, id + EXT);
    const c = cachedMeta(file);
    if (!c) continue;
    let m = c.m;
    if (!m) {
      let buf: Buffer;
      try { buf = await fs.promises.readFile(file); } catch { continue; }
      m = remember(file, c.st, buf);
      await new Promise((r) => setImmediate(r));
    }
    out.push({ id, ts: tsOf(id), bytes: m.size, elements: m.elements, hash: m.hash });
  }
  return out;
}

/** One version's bytes and full sha1 hash (the same hash the boards route uses for the file on disk). */
export function read(project: string, name: string, id: string): { content: Buffer; hash: string } {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new BoardHistoryError('Invalid version id');
  const dir = historyDir(project, name, false);
  const file = dir && path.join(dir, id + EXT);
  let st: fs.Stats | null = null;
  try { if (file) st = fs.lstatSync(file); } catch { /* missing */ }
  if (!file || !st?.isFile()) throw new BoardHistoryError('No such version', 404);
  const content = fs.readFileSync(file);
  return { content, hash: sha1(content) };
}

/**
 * Which versions to delete. Input newest first. The newest version is always kept; then everything from the last
 * 24h; then at most one per hour for 7 days; then one per day (server-local day) for 90 days; older ones go. If more
 * than max remain, the most crowded ones go first (the version closest in time to its neighbours, never the newest
 * or the oldest), so a burst of autosaves gets thinned before the older, sparser history does.
 */
export function planPrune(versions: { id: string; ts: number }[], now = Date.now(), max = MAX_VERSIONS): string[] {
  const keep: { id: string; ts: number }[] = [];
  const drop: string[] = [];
  const hours = new Set<number>();
  const days = new Set<string>();
  versions.forEach((v, i) => {
    const age = now - v.ts;
    let ok = false;
    if (i === 0 || age < DAY) ok = true;
    else if (age < 7 * DAY) { const k = Math.floor(v.ts / HOUR); ok = !hours.has(k); hours.add(k); }
    else if (age < 90 * DAY) { const k = new Date(v.ts).toDateString(); ok = !days.has(k); days.add(k); }
    if (ok) keep.push(v); else drop.push(v.id);
  });
  while (keep.length > Math.max(max, 2)) {
    let best = -1, bestGap = Infinity;
    for (let i = 1; i < keep.length - 1; i++) {
      const gap = keep[i - 1].ts - keep[i + 1].ts;
      if (gap < bestGap) { bestGap = gap; best = i; }
    }
    drop.push(keep.splice(best, 1)[0].id);
  }
  return drop;
}

/** Most disk one board's history may use (image-heavy boards add up fast; ~ has no snapshot protection). */
export const MAX_HISTORY_BYTES = 500 * 1024 * 1024;

function pruneDir(dir: string, now: number) {
  for (const id of planPrune(ids(dir).map((id) => ({ id, ts: tsOf(id) })), now)) {
    const file = path.join(dir, id + EXT);
    fs.rmSync(file, { force: true });
    meta.delete(file);
  }
  // Byte budget: drop the oldest versions (never the newest) until the board's history fits.
  const left = ids(dir).sort();
  const size = (id: string) => { try { return fs.statSync(path.join(dir, id + EXT)).size; } catch { return 0; } };
  let total = left.reduce((n, id) => n + size(id), 0);
  for (const id of left.slice(0, -1)) {
    if (total <= MAX_HISTORY_BYTES) break;
    total -= size(id);
    fs.rmSync(path.join(dir, id + EXT), { force: true });
    meta.delete(path.join(dir, id + EXT));
  }
}

/** Apply the retention rules to one board's history now (record() already does this after each new version). */
export function prune(project: string, name: string, now = Date.now()) {
  const dir = historyDir(project, name, false);
  if (dir) pruneDir(dir, now);
}

/** Move a board's history with it on rename. If the new name already has history (e.g. a deleted board's), merge. */
export function renameHistory(project: string, from: string, to: string) {
  const src = historyDir(project, from, false);
  if (!src || from === to) return;
  const dstParent = path.dirname(src);
  const dst = path.join(dstParent, to);
  let exists = false;
  try { const st = fs.lstatSync(dst); if (st.isSymbolicLink() || !st.isDirectory()) throw new BoardHistoryError('Board history target is not a plain folder'); exists = true; } catch (e) { if (e instanceof BoardHistoryError) throw e; }
  for (const id of ids(src)) meta.delete(path.join(src, id + EXT));
  if (!exists) { fs.renameSync(src, dst); return; }
  for (const f of fs.readdirSync(src)) {
    if (!fs.existsSync(path.join(dst, f))) fs.renameSync(path.join(src, f), path.join(dst, f));
  }
  fs.rmSync(src, { recursive: true, force: true });
  pruneDir(dst, Date.now());
}

/** Remove a board's version history (its folder under board-history; .codeworks/board-history itself stays). */
export function deleteHistory(project: string, name: string) {
  const dir = historyDir(project, name, false);
  if (!dir) return;
  for (const id of ids(dir)) meta.delete(path.join(dir, id + EXT));
  fs.rmSync(dir, { recursive: true, force: true });
}
