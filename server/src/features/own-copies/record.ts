import crypto from 'node:crypto';
import path from 'node:path';
import type { KV } from '../../lib/db.js';

/**
 * Which own copies CodeWorks made (kv `ownCopies`), and the lookup every part that must know a copy uses: the session start
 * and list, folder mates, the project name of a hook event (lib/normalize.ts), resolveProjectDir. It imports nothing of
 * CodeWorks' own, so the lowest layers can use it. A copy lives outside every project, in CodeWorks' own folder
 * `<copies root>/<16 hex of sha256 of the project's real path>/<name>` (copies.ts makes it); a path counts as a copy only
 * when it is a recorded copy's folder or inside it, nothing else under that folder.
 */

/** One copy CodeWorks made. Paths are real paths. */
export interface OwnCopy {
  /** Its folder's name, `copy-<n>` or one asked for, and its branch's last part. */
  name: string;
  path: string;
  /** The project folder (the person's checkout) it was made from. */
  project: string;
  /** Its branch, `cw/<name>`. */
  branch: string;
  /** The commit it started from. */
  base: string;
  /** The branch the project was on when it was made. */
  from: string | null;
  at: number;
  /** Made for a session's own start (a helper), not from the person's New session. */
  by?: 'session';
}

export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const BRANCH_PREFIX = 'cw/';
export const KV_KEY = 'ownCopies';

/** The folder under the copies root that holds one project's copies: 16 hex of the sha256 of its real path. */
export const projectKey = (project: string): string => crypto.createHash('sha256').update(project).digest('hex').slice(0, 16);

const within = (p: string, dir: string) => p === dir || p.startsWith(dir + path.sep);

export function isCopy(x: unknown): x is OwnCopy {
  const c = x as Record<string, unknown>;
  if (!c || typeof c !== 'object') return false;
  if (typeof c.name !== 'string' || !NAME_RE.test(c.name) || typeof c.path !== 'string' || typeof c.project !== 'string' || !path.isAbsolute(c.path) || !path.isAbsolute(c.project)) return false;
  if (c.branch !== BRANCH_PREFIX + c.name || typeof c.base !== 'string' || !(c.from === null || typeof c.from === 'string') || typeof c.at !== 'number') return false;
  if (c.by !== undefined && c.by !== 'session') return false;
  // Its folder is <root>/<key of its project>/<name>, and never inside the project or the project inside it.
  return path.basename(c.path) === c.name && path.basename(path.dirname(c.path)) === projectKey(c.project) && !within(c.path, c.project) && !within(c.project, c.path);
}

let records: Record<string, OwnCopy> = {};
/** The copies folder in use (copies.ts sets it; tests use their own). Null until then: config.ts COPIES_DIR is meant. */
let root: string | null = null;
export function setCopiesRoot(r: string): void { root = path.resolve(r); }
export const copiesRoot = (): string | null => root;

export function readRecords(kv: KV): Record<string, OwnCopy> {
  const raw = kv.get<Record<string, unknown>>(KV_KEY, {});
  const next: Record<string, OwnCopy> = {};
  for (const [k, v] of Object.entries(raw && typeof raw === 'object' ? raw : {})) if (isCopy(v) && v.path === k) next[k] = v;
  return next;
}
/** Reads the record from CodeWorks' store (Sessions does it when it starts, so the lookup knows the copies at once). */
export function loadOwnCopies(kv: KV): void { records = readRecords(kv); }
export function saveRecords(kv: KV, next: Record<string, OwnCopy>): void { kv.set(KV_KEY, next); records = next; }
export const allRecords = (): OwnCopy[] => Object.values(records);
export const recordAt = (p: string): OwnCopy | undefined => records[p];

/**
 * The copy `dir` is (or is inside), or null. By the path's text only (no file system call: session lists ask it for every
 * session): copies are made and recorded by their real path, and anything that must trust a copy checks it on disk itself
 * (copies.ts verified, resolveProjectDir).
 */
export function ownCopyAt(dir: string | undefined | null): OwnCopy | null {
  if (!dir || !path.isAbsolute(dir)) return null;
  const norm = path.resolve(dir);
  for (const c of Object.values(records)) if (within(norm, c.path)) return c;
  return null;
}
