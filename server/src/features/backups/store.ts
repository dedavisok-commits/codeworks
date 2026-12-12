import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { DATA_DIR, STATE_DIR } from '../../config.js';
import { parseSchedule } from '../../lib/schedule.js';
import { makePrivateDir } from '../../services/sessions.js';

/**
 * Backups' settings, state and keys.
 *  - Settings (the feature's own, PUT /api/features/backups/settings): where the copies go (`repository`: an S3-compatible
 *    bucket the person owns, `s3:https://host/bucket/folder`, or a folder on another drive of this server, checked in backup.ts), when (`schedule`, the
 *    shared schedule words), how many copies are kept (`keepLast`), and which projects (`projects`, empty = every project
 *    Backups may take). No secret is ever in the settings.
 *  - The keys: for each repository (named by a hash of its address), its password and the bucket's access key, each in its
 *    own private file (0600, in a 0700 folder) under CodeWorks' data folder, written only by the person's own routes (first
 *    to a pending file, put in place only once restic has made the repository with it) and read only to run restic.
 *  - The state (kv `feature:backups:state`): set up, confirmed, and the last backup's and drill's outcome.
 */

export interface BackupSettings { repository: string; schedule: string; keepLast: number; projects: string[] }
export const DEFAULTS: BackupSettings = { repository: '', schedule: 'daily at 3am', keepLast: 14, projects: [] };

export interface Outcome { at: number; ok: boolean; why?: string; files?: number; bytes?: number; snapshot?: string }
export interface BackupState {
  /** The repository the password was made for (a changed repository needs setting up again). */
  setUpFor?: string;
  /** The person typed the password's last four characters back. */
  confirmedAt?: number;
  lastAttempt?: number;
  lastBackup?: Outcome;
  lastGood?: Outcome;
  /**
   * The file count a new copy is held against (under half of it: the older copies are kept). Set from a copy whose older
   * copies were cleared; a copy that was held (under half, or no projects) never lowers it, so the hold lasts until a copy is
   * back to at least half or the person accepts the smaller one (POST /api/backups/accept-smaller). Unset: lastGood's count.
   */
  baselineFiles?: number;
  /** The last copy was held: the older copies are being kept until the person accepts it or a copy is back. */
  held?: boolean;
  /** The held copy's file count (a held copy that also left unreadable files out is not lastGood): accepting sets the baseline to it. */
  heldFiles?: number;
  lastDrill?: Outcome;
  lastGoodDrill?: Outcome;
  /** The last Take everything with me: done, done with a warning from tar, or failed. */
  lastExport?: Outcome & { warn?: string };
}
const STATE_KEY = 'feature:backups:state';
export const readState = (ctx: Ctx): BackupState => {
  const v = ctx.kv.get<unknown>(STATE_KEY, {});
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as BackupState) : {};
};
export const writeState = (ctx: Ctx, s: BackupState): void => ctx.kv.set(STATE_KEY, s);

/** A repository CodeWorks will use: an https S3 address, or an absolute folder (checked again where it is used). */
export function repositoryProblem(r: string): string | null {
  if (!r) return null;
  if (r.length > 1000 || /[\u0000-\u001f\s]/.test(r)) return 'The place for the copies must be one line with no spaces.';
  if (r.startsWith('s3:')) {
    let u: URL;
    try { u = new URL(r.slice(3)); } catch { return 'An S3 bucket is written s3:https://host/bucket (or s3:https://host/bucket/folder).'; }
    if (u.protocol !== 'https:') return 'The bucket must be reached over https.';
    if (u.username || u.password || u.search || u.hash) return 'Leave keys out of the address: they go in the boxes for the access key.';
    if (u.pathname.split('/').filter(Boolean).length < 1) return 'Name the bucket after the host: s3:https://host/bucket.';
    return null;
  }
  if (path.isAbsolute(r) && path.resolve(r) === r.replace(/\/+$/, '')) return null;
  return 'Use s3:https://host/bucket for a bucket, or a whole folder path starting with / on this server.';
}

export function parseSettings(input: unknown): BackupSettings {
  if (input === undefined || input === null) return { ...DEFAULTS };
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('The backup settings must be sent as an object.');
  const v = input as Record<string, unknown>;
  const out = { ...DEFAULTS };
  if (v.repository !== undefined) {
    if (typeof v.repository !== 'string') throw new Error('The place for the copies must be text.');
    const r = v.repository.trim();
    const p = repositoryProblem(r);
    if (p) throw new Error(p);
    out.repository = r;
  }
  if (v.schedule !== undefined) {
    if (typeof v.schedule !== 'string') throw new Error('When to back up must be text.');
    const s = parseSchedule(v.schedule);
    if (!s.ok) throw new Error(`When to back up: ${s.error}`);
    out.schedule = s.text;
  }
  if (v.keepLast !== undefined) {
    if (typeof v.keepLast !== 'number' || !Number.isInteger(v.keepLast) || v.keepLast < 1 || v.keepLast > 365) throw new Error('Copies kept must be a whole number from 1 to 365.');
    out.keepLast = v.keepLast;
  }
  if (v.projects !== undefined) {
    if (!Array.isArray(v.projects) || v.projects.length > 500 || v.projects.some((p) => typeof p !== 'string' || !path.isAbsolute(p) || p.length > 4096)) throw new Error('Projects must be a list of project folders.');
    out.projects = [...new Set(v.projects as string[])];
  }
  return out;
}

/** The private folders: keys under the data folder, work (staging, the drill, the cache) under the state folder. */
export const keysDir = (): string => path.join(DATA_DIR, 'backups');
export const workDir = (): string => path.join(STATE_DIR, 'backups');
/** A repository's own key files: one password and one bucket key per repository, named by a hash of its address. */
export const repoTag = (repository: string): string => crypto.createHash('sha256').update(repository).digest('hex').slice(0, 16);
export const passwordName = (repository: string): string => `${repoTag(repository)}.password`;
export const bucketName = (repository: string): string => `${repoTag(repository)}.bucket.json`;

/** A new private file (0600, never an existing one) in the keys folder, not yet under its own name: its path. */
export function writePending(data: string): string {
  const dir = makePrivateDir(keysDir());
  const tmp = path.join(dir, `.pending-${crypto.randomBytes(9).toString('hex')}`);
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  return tmp;
}
/** Put a pending file in place under its name (one rename in the same folder). */
export const promote = (pending: string, name: string): void => fs.renameSync(pending, path.join(keysDir(), name));
/** Forget a pending file that wasn't used. */
export const dropPending = (pending: string): void => { try { fs.unlinkSync(pending); } catch { /* gone */ } };
/** Write a private file whole: pending first, then renamed over the old one. */
export function writePrivate(name: string, data: string): string { const p = writePending(data); promote(p, name); return path.join(keysDir(), name); }

/** A private file's text, or null (missing, a link, or not private). */
export function readPrivate(name: string): string | null {
  const file = path.join(keysDir(), name);
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || (st.mode & 0o077) !== 0) return null;
    return fs.readFileSync(file, 'utf8');
  } catch { return null; }
}
export const keyFile = (name: string): string => path.join(keysDir(), name);

export interface BucketKey { keyId: string; secret: string }
export function bucketKey(repository: string): BucketKey | null {
  const t = readPrivate(bucketName(repository));
  if (!t) return null;
  try { const v = JSON.parse(t) as BucketKey; return typeof v.keyId === 'string' && typeof v.secret === 'string' ? v : null; } catch { return null; }
}
