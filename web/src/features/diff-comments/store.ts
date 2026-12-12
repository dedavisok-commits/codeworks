import { useCallback, useEffect, useState } from 'react';

/**
 * Line comments on the diff: the comments waiting to be sent, kept in this browser (localStorage, inside try/catch, the way
 * the Conversation window keeps its drafts), one list per project. They survive a reload and a CodeWorks restart, and go
 * once sent or cleared. Each remembers the diff it was written on (which view, and a hash of both texts), because line
 * numbers move while Claude edits: shown on a different diff of the same file and view, it is drawn as "written on an older
 * diff" and no longer marks a line. That is worked out when drawing (isOlder), never stored, so looking at a diff never
 * writes: two windows showing different diffs of one file can't keep rewriting each other's list. Comments older than
 * KEEP_DAYS go when a list is read, and all projects' lists together hold at most MAX_TOTAL.
 */

export type Side = 'old' | 'new';
export type DiffRef = { kind: 'commit'; hash: string } | { kind: 'uncommitted'; staged: boolean; at: number };

export interface DiffComment {
  id: string;
  path: string;
  side: Side;
  line: number;
  /** The line's text in the diff it was written on ('' with lineTooLong when it was longer than the server quotes). */
  lineText: string;
  lineTooLong?: boolean;
  note: string;
  /** Which view of the file: `c:<hash>` a commit, `s` staged, `u` not staged. */
  view: string;
  diffHash: string;
  ref: DiffRef;
  at: number;
}

/** Comments waiting in one project (the server takes at most 50 in one message). */
export const MAX_COMMENTS = 50;
/** Comments in all projects' lists together, in this browser. */
export const MAX_TOTAL = 500;
/** A comment waiting longer than this is dropped when its list is read. */
export const KEEP_DAYS = 30;
const KEEP_MS = KEEP_DAYS * 86_400_000;
/** One comment's words (the server's limit). */
export const MAX_NOTE = 4000;
/** The longest line text sent; a longer line goes without its text (the server's masker hides longer lines whole). */
export const MAX_LINE_TEXT = 1000;

const PREFIX = 'cw-diff-comments:';
export const storageKey = (project: string) => `${PREFIX}${project}`;

/** A short hash of a diff's two texts (cyrb53): enough to tell one diff of a file from the next. */
export function diffHash(original: string, modified: string): string {
  const s = `${original}\u0000${modified}`;
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export const viewKey = (d: { hash?: string; staged: boolean }): string => (d.hash ? `c:${d.hash}` : d.staged ? 's' : 'u');

const isComment = (x: unknown): x is DiffComment => {
  if (!x || typeof x !== 'object') return false;
  const c = x as Record<string, unknown>;
  const ref = c.ref as Record<string, unknown> | undefined;
  return typeof c.id === 'string' && typeof c.path === 'string' && (c.side === 'old' || c.side === 'new') && Number.isInteger(c.line) && (c.line as number) > 0
    && typeof c.lineText === 'string' && typeof c.note === 'string' && typeof c.view === 'string' && typeof c.diffHash === 'string' && typeof c.at === 'number'
    && !!ref && ((ref.kind === 'commit' && typeof ref.hash === 'string') || (ref.kind === 'uncommitted' && typeof ref.staged === 'boolean' && typeof ref.at === 'number'));
};

/** A list as stored: its comments still kept, and whether the stored text held anything else (expired, broken, too many). */
function read(key: string, now: number): { list: DiffComment[]; dropped: boolean } {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return { list: [], dropped: false };
    const all: unknown = JSON.parse(raw);
    if (!Array.isArray(all)) return { list: [], dropped: true };
    const list = all.filter((c): c is DiffComment => isComment(c) && c.at > now - KEEP_MS).slice(0, MAX_COMMENTS);
    return { list, dropped: list.length !== all.length };
  } catch { return { list: [], dropped: true }; }
}

/** Puts a list back as `list` (removed when empty). Only called when the stored text held something dropped: the same for every window, so it settles. */
function rewrite(key: string, list: DiffComment[]) {
  try { if (list.length) localStorage.setItem(key, JSON.stringify(list)); else localStorage.removeItem(key); } catch { /* storage blocked */ }
}

export function load(project: string, now = Date.now()): DiffComment[] {
  const key = storageKey(project);
  const r = read(key, now);
  if (r.dropped) rewrite(key, r.list);
  return r.list;
}

/** Comments kept in every other project's list (expired ones are dropped on the way). */
function countElsewhere(project: string, now: number): number {
  let n = 0;
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith(PREFIX) && k !== storageKey(project)) keys.push(k); }
    for (const k of keys) { const r = read(k, now); if (r.dropped) rewrite(k, r.list); n += r.list.length; }
  } catch { /* storage blocked */ }
  return n;
}

const listeners = new Set<(project: string) => void>();

/**
 * False: the browser's storage refused it (blocked, or full), or a list that grows would take all projects past MAX_TOTAL.
 * Taking comments off always works.
 */
export function save(project: string, list: DiffComment[], now = Date.now()): boolean {
  let ok = true;
  if (list.length > load(project, now).length && list.length + countElsewhere(project, now) > MAX_TOTAL) return false;
  try {
    if (list.length) localStorage.setItem(storageKey(project), JSON.stringify(list));
    else localStorage.removeItem(storageKey(project));
  } catch { ok = false; }
  for (const l of listeners) l(project);
  return ok;
}

/** The diff shown now: a file, its view and the hash of its two texts. */
export interface Shown { path: string; view: string; hash: string }

/** Written on another diff of the file and view shown now (worked out when drawing; never stored). */
export const isOlder = (c: DiffComment, shown: Shown | null | undefined): boolean => !!shown && c.path === shown.path && c.view === shown.view && c.diffHash !== shown.hash;

/** Is the session's folder the project folder, or inside it? (The server checks the real paths again.) */
export function sessionInProject(cwd: string | undefined, project: string): boolean {
  if (!cwd || !project) return false;
  const p = project.replace(/\/+$/, '');
  const c = cwd.replace(/\/+$/, '');
  return c === p || c.startsWith(`${p}/`);
}

/** What the server is sent for one comment. */
export const forServer = (c: DiffComment) => ({ path: c.path, line: c.line, side: c.side, note: c.note, lineText: c.lineText, ...(c.lineTooLong ? { lineTooLong: true } : {}), ref: c.ref });

/** A project's comments, shared by every part of this window and other windows of this browser. */
export function useComments(project: string): [DiffComment[], (next: DiffComment[]) => boolean] {
  const [list, setList] = useState<DiffComment[]>(() => (project ? load(project) : []));
  useEffect(() => {
    setList(project ? load(project) : []);
    const mine = (p: string) => { if (p === project) setList(load(project)); };
    listeners.add(mine);
    const other = (e: StorageEvent) => { if (e.key === storageKey(project)) setList(load(project)); };
    window.addEventListener('storage', other);
    return () => { listeners.delete(mine); window.removeEventListener('storage', other); };
  }, [project]);
  const set = useCallback((next: DiffComment[]) => save(project, next), [project]);
  return [list, set];
}

let seq = 0;
export const newId = () => `${Date.now().toString(36)}-${(seq++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
