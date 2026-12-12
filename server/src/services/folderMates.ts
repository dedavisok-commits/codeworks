import fs from 'node:fs';
import path from 'node:path';
import type { DB } from '../lib/db.js';
import { safeJson } from '../lib/db.js';
import type { ProjectRoots } from '../lib/normalize.js';
import type { SessionStatus, SessionView } from '../lib/state.js';
import { projectFolderOf } from './sessions.js';
import { ownCopyAt } from '../features/own-copies/record.js';

/**
 * Two sessions in one folder (the feature "Warn when two sessions work in one folder"). Two Claude sessions working in
 * the same repo can overwrite each other's edits, or sweep each other's unfinished changes into a commit or a stash.
 * This finds the other sessions running in a folder and the files each of them changed in the last hour, from
 * CodeWorks' own events (each Edit, Write, MultiEdit or NotebookEdit Claude Code reports through its hooks). New
 * session, Resume and the worksheet's "Also here" note show what it finds; nothing is ever refused because of it.
 */

/**
 * Sessions a feature says are not mates (Second look's reviewers: they only read, by design a second session in the folder).
 * Set by the feature's service while it is on and cleared when it is turned off, so a switch never removes the warning.
 */
let notMates: (v: SessionView) => boolean = () => false;
export function setNotMates(f: ((v: SessionView) => boolean) | null): void { notMates = f ?? (() => false); }

/** How far back "the files it changed" looks: the last hour. */
export const MATE_WINDOW_MS = 60 * 60_000;
/** At most this many files per session, newest first (a long list is cut, and says so). */
export const MAX_MATE_FILES = 40;
/** The tools whose `file_path` (or `notebook_path`) is a file Claude changed. */
export const EDIT_TOOLS: readonly string[] = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'];

/** One file a session changed: its full path, the path shown (inside the shared folder when it is in it), and when. */
export interface MateFile { path: string; shown: string; at: number }
/** Another session running in the same folder. */
export interface FolderMate {
  id: string; tmux?: string; name?: string; project: string; cwd: string; host?: string;
  status: SessionStatus; activity: string; lastEventAt: number;
  /** Started outside CodeWorks (a terminal of its own): CodeWorks only hears it. */
  outside: boolean;
  /** The files it changed in the last hour, newest first (at most MAX_MATE_FILES), and how many there were in all. */
  files: MateFile[]; fileCount: number;
}

/**
 * Where a session works, for "the same folder": on this server, the project folder that holds it (so the project and a
 * folder inside it are one place: one repo), else the folder itself, as its real path. On another box nothing can be
 * looked up on disk, so it is the path as given. `host` keeps the boxes apart: a folder on a box is never the same
 * place as the same path on this server, or on another box.
 * An own copy of a project (features/own-copies/copies.ts) is a place of its own: its folder is a separate checkout, so
 * a session there and one in the project don't share files.
 */
export interface WorkPlace { host: string; dir: string; project: boolean }

export function workPlace(cwd: string, host: string | undefined, roots: ProjectRoots): WorkPlace | null {
  if (!cwd || !path.isAbsolute(cwd)) return null;
  if (host) return { host, dir: path.posix.normalize(cwd).replace(/\/+$/, '') || '/', project: false };
  const copy = ownCopyAt(cwd);
  if (copy) return { host: '', dir: copy.path, project: true };
  const project = projectFolderOf(cwd, roots);
  if (project) return { host: '', dir: project.path, project: true };
  let real: string;
  try { real = fs.realpathSync(cwd); } catch { real = path.resolve(cwd); }
  return { host: '', dir: real, project: false };
}

/**
 * Is `b` the same place as `a`? Same box, and on this server the same project folder (or the same folder, outside every
 * project). On a box, where projects can't be looked up, one folder inside the other counts too, as a project there
 * and a folder inside it.
 */
export function samePlace(a: WorkPlace, b: WorkPlace): boolean {
  if (a.host !== b.host) return false;
  if (a.dir === b.dir) return true;
  if (!a.host) return false;
  const inside = (x: string, y: string) => y === '/' || x.startsWith(y + '/');
  return inside(a.dir, b.dir) || inside(b.dir, a.dir);
}

/**
 * A session that counts as running in its folder: not ended (finished, failed, or found gone). A session outside
 * CodeWorks counts while it is still heard from (Sessions.reapMissing ends it when its process is gone).
 */
export function isRunning(v: SessionView): boolean {
  return v.status !== 'done' && v.status !== 'failed';
}

/**
 * The files each of these sessions changed since `since`, newest first, from the event log: one SQL query, of the
 * post_tool_use events of the edit tools only. A capped payload that lost its tool_input names no file and is skipped.
 */
export function filesChanged(db: DB, ids: readonly string[], since: number): Map<string, Array<{ path: string; at: number }>> {
  const out = new Map<string, Array<{ path: string; at: number }>>();
  if (!ids.length) return out;
  const rows = db.prepare(
    `SELECT session_id, ts, payload FROM events WHERE kind = 'post_tool_use' AND ts >= ? AND session_id IN (${ids.map(() => '?').join(',')})
     AND json_valid(payload) AND json_extract(payload, '$.tool_name') IN (${EDIT_TOOLS.map(() => '?').join(',')}) ORDER BY ts DESC, id DESC LIMIT 5000`,
  ).all(since, ...ids, ...EDIT_TOOLS) as Array<{ session_id: string; ts: number; payload: string }>;
  for (const r of rows) {
    const p = safeJson(r.payload) as { tool_input?: { file_path?: unknown; notebook_path?: unknown } } | null;
    const f = p && typeof p === 'object' ? (typeof p.tool_input?.file_path === 'string' ? p.tool_input.file_path : typeof p.tool_input?.notebook_path === 'string' ? p.tool_input.notebook_path : '') : '';
    if (!f) continue;
    const list = out.get(r.session_id) ?? [];
    if (!list.some((x) => x.path === f)) list.push({ path: f, at: r.ts });
    out.set(r.session_id, list);
  }
  return out;
}

/** A file's path as shown: inside the shared folder, the part after it; anywhere else, the full path. */
export function shownPath(file: string, place: WorkPlace | null, cwd: string): string {
  const base = place?.dir || cwd;
  const p = place?.host ? path.posix : path;
  if (base && file.startsWith(base + '/')) return file.slice(base.length + 1);
  if (base && !path.isAbsolute(file)) return p.normalize(file);
  return file;
}

/**
 * The other sessions running where `cwd` is (on box `host`, or this server when it is empty), leaving out the session
 * ids in `except` (the session asking, or the conversation being resumed), each with the files it changed in the last
 * hour. Newest activity first.
 */
export function folderMates(o: {
  db: DB; sessions: readonly SessionView[]; roots: ProjectRoots; cwd: string; host?: string; except?: readonly string[]; now?: number;
}): { place: WorkPlace | null; mates: FolderMate[]; changed: Map<string, Array<{ path: string; at: number }>> } {
  const now = o.now ?? Date.now();
  const place = workPlace(o.cwd, o.host || undefined, o.roots);
  if (!place) return { place, mates: [], changed: new Map() };
  const except = new Set(o.except ?? []);
  const found = o.sessions.filter((v) => !except.has(v.id) && !(v.tmux && except.has(v.tmux)) && isRunning(v) && v.cwd && !notMates(v))
    .filter((v) => { const w = workPlace(v.cwd, v.host, o.roots); return !!w && samePlace(place, w); });
  const files = filesChanged(o.db, found.map((v) => v.id), now - MATE_WINDOW_MS);
  const mates = found.map((v): FolderMate => {
    const all = files.get(v.id) ?? [];
    return {
      id: v.id, ...(v.tmux ? { tmux: v.tmux } : {}), ...(v.name ? { name: v.name } : {}), project: v.project, cwd: v.cwd,
      ...(v.host ? { host: v.host } : {}), status: v.status, activity: v.activity, lastEventAt: v.lastEventAt, outside: !v.tmux,
      files: all.slice(0, MAX_MATE_FILES).map((f) => ({ ...f, shown: shownPath(f.path, place, o.cwd) })), fileCount: all.length,
    };
  });
  return { place, mates: mates.sort((a, b) => b.lastEventAt - a.lastEventAt), changed: files };
}

/**
 * The worksheet's "Also here" note for session `v`: the others in its folder, the files it changed itself in the last
 * hour, and the files that both it and another of them changed (full paths).
 */
export function matesOfSession(o: { db: DB; sessions: readonly SessionView[]; roots: ProjectRoots; v: SessionView; now?: number }): {
  mates: FolderMate[]; mine: MateFile[]; mineCount: number; both: string[];
} {
  const now = o.now ?? Date.now();
  const { place, mates, changed } = folderMates({ db: o.db, sessions: o.sessions, roots: o.roots, cwd: o.v.cwd, host: o.v.host, except: [o.v.id], now });
  if (!mates.length) return { mates, mine: [], mineCount: 0, both: [] };
  const own = filesChanged(o.db, [o.v.id], now - MATE_WINDOW_MS).get(o.v.id) ?? [];
  const mine = own.slice(0, MAX_MATE_FILES).map((f) => ({ ...f, shown: shownPath(f.path, place, o.v.cwd) }));
  // Compared on every file each side changed in the hour, not only the ones shown.
  const ownSet = new Set(own.map((f) => f.path));
  const both = new Set<string>();
  for (const list of changed.values()) for (const f of list) if (ownSet.has(f.path)) both.add(f.path);
  return { mates, mine, mineCount: own.length, both: [...both] };
}
