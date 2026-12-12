import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from '../../config.js';
import type { FeatureStore } from '../types.js';
import { MAX_LISTED, MAX_REVIEW_BYTES, newReviewId, parseReview, renderReview, REVIEW_ID, type Review } from './review.js';

/**
 * Where reviews are kept: CodeWorks' own private folder `<state folder>-reviews/<id>/`, never the project. A session works in the
 * project and can write anywhere in it, so a review kept there could be rewritten (a finding removed, the diff the reviewer reads
 * changed). Each review folder holds: record.json (who may report it: the reviewer's own session id and tmux name, written by the
 * route that started it), review.md (the findings), diff and brief.md (what the reviewer reads; the launch part gives the reviewer
 * read access to this one folder). The folder sits beside the state folder, not inside it, because a launch part may not hand a
 * session a folder inside CodeWorks' own. Mode 0700 / 0600; links are refused. Same-account programs can still reach it by its path:
 * this keeps the project and the launch options from being a way in, it is not a lock against code running as the same user.
 */
export const reviewsRoot = (): string => `${path.resolve(STATE_DIR)}-reviews`;
export const reviewDir = (id: string): string => path.join(reviewsRoot(), id);
export const KEEP_PER_PROJECT = 30;
export const KEEP_DAYS = 30;
/** Names read in one scan: a safety ceiling only; the per-project cap (prune) is what keeps the folder small. */
const MAX_SCAN = 5000;
const MAX_FILE = 256 * 1024;
/**
 * The review file's size on disk, in bytes. The review itself is capped in characters (MAX_REVIEW_BYTES, checked by parseReview), and
 * one UTF-16 character is up to 3 bytes in UTF-8 (a surrogate pair, 2 characters, is 4), so a report in a non-Latin script that
 * was accepted and saved must still read back.
 */
const MAX_REVIEW_FILE = MAX_REVIEW_BYTES * 3;

export interface Record_ {
  id: string;
  project: string;
  /** The session the changes were made in (where Send goes); 'unknown' when none was given. */
  session: string;
  /** The reviewer: the session id chosen before it started, and its tmux name once it did. Reports are checked against these. */
  reviewerSession: string;
  tmux: string | null;
  startedAt: number;
  /** The person dismissed the whole review. */
  hidden: boolean;
}

const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

function ensureRoot(): string {
  const root = reviewsRoot();
  let st: fs.Stats | null = null;
  try { st = fs.lstatSync(root); } catch { /* new */ }
  if (st && (st.isSymbolicLink() || !st.isDirectory())) throw fail(500, 'The reviews folder is not a plain folder, so nothing was kept.');
  if (st && st.uid !== process.getuid?.()) throw fail(500, 'The reviews folder belongs to another user, so nothing was kept.');
  if (!st) fs.mkdirSync(root, { mode: 0o700 });
  else if ((st.mode & 0o077) !== 0 && st.uid === process.getuid?.()) fs.chmodSync(root, 0o700);
  return root;
}

const plainFile = (file: string): boolean => { try { const st = fs.lstatSync(file); return st.isFile() && st.nlink === 1; } catch { return false; } };

function readText(file: string, max: number): string | null {
  if (!plainFile(file)) return null;
  let fd = -1;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > max) return null;
    return fs.readFileSync(fd, 'utf8');
  } catch { return null; } finally { if (fd >= 0) { try { fs.closeSync(fd); } catch { /* closed */ } } }
}

/** A new file (never over one) or, with `replace`, a new file renamed over the old. */
function put(file: string, text: string, replace = false): void {
  if (!replace) { fs.writeFileSync(file, text, { flag: 'wx', mode: 0o600 }); return; }
  const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 });
  try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw e; }
}

export function readRecord(id: string): Record_ | null {
  if (!REVIEW_ID.test(id)) return null;
  const t = readText(path.join(reviewDir(id), 'record.json'), MAX_FILE);
  if (!t) return null;
  try {
    const r = JSON.parse(t) as Partial<Record_>;
    if (r.id !== id || typeof r.project !== 'string' || typeof r.session !== 'string' || typeof r.reviewerSession !== 'string' || typeof r.startedAt !== 'number') return null;
    return { id, project: r.project, session: r.session, reviewerSession: r.reviewerSession, tmux: typeof r.tmux === 'string' ? r.tmux : null, startedAt: r.startedAt, hidden: r.hidden === true };
  } catch { return null; }
}

export function writeRecord(rec: Record_): void { put(path.join(reviewDir(rec.id), 'record.json'), JSON.stringify(rec), true); }

export function readReview(id: string): Review | null {
  if (!REVIEW_ID.test(id)) return null;
  const t = readText(path.join(reviewDir(id), 'review.md'), MAX_REVIEW_FILE);
  return t ? parseReview(t, id) : null;
}

export function saveReview(r: Review): void { put(path.join(reviewDir(r.id), 'review.md'), renderReview(r), true); }

/** Makes the review's folder with its four files. Returns its id. */
export function createReview(rec: Omit<Record_, 'id' | 'hidden' | 'tmux'>, review: Omit<Review, 'id'>, diff: string, brief: string): string {
  const root = ensureRoot();
  for (let tries = 0; tries < 5; tries++) {
    const id = newReviewId();
    const dir = path.join(root, id);
    try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue; throw e; }
    try {
      put(path.join(dir, 'diff'), diff);
      put(path.join(dir, 'brief.md'), brief);
      put(path.join(dir, 'review.md'), renderReview({ ...review, id }));
      put(path.join(dir, 'record.json'), JSON.stringify({ ...rec, id, tmux: null, hidden: false }));
    } catch (e) { discard(id); throw e; }
    return id;
  }
  throw fail(500, 'Could not pick a free review name. Try again.');
}

export function discard(id: string): void {
  if (!REVIEW_ID.test(id)) return;
  try { fs.rmSync(reviewDir(id), { recursive: true, force: true }); } catch { /* left; private */ }
}

/** The reviews folder is read only when it is a real folder owned by this user (the same test ensureRoot makes before it writes). */
const rootOk = (): boolean => {
  try { const st = fs.lstatSync(reviewsRoot()); return st.isDirectory() && !st.isSymbolicLink() && st.uid === process.getuid?.(); } catch { return false; }
};

const ids = (): string[] => {
  if (!rootOk()) return [];
  try { return fs.readdirSync(reviewsRoot()).filter((n) => REVIEW_ID.test(n)).slice(0, MAX_SCAN); } catch { return []; }
};

/** Ids of the reviews started within `ms` of now. */
export const recentIds = (ms: number, now = Date.now()): string[] => ids().filter((id) => { const r = readRecord(id); return !!r && now - r.startedAt <= ms; });

/** The records of one project, newest first (every record is small; the review files are read only for the ones kept). */
export function recordsOf(project: string): Record_[] {
  return ids().map(readRecord).filter((r): r is Record_ => !!r && r.project === project).sort((a, b) => b.startedAt - a.startedAt);
}

/** The newest reviews of a project that the person has not dismissed: sorted first, capped, and only then read. */
export function listReviews(project: string): Array<{ review: Review; record: Record_ }> {
  const out: Array<{ review: Review; record: Record_ }> = [];
  for (const record of recordsOf(project).filter((r) => !r.hidden).slice(0, MAX_LISTED)) {
    const review = readReview(record.id);
    if (review) out.push({ review, record });
  }
  return out;
}

/** The reviewer sessions of reviews on disk (any state), for the folder-mate filter and the tab mark. */
export function reviewerSessions(): Set<string> {
  return new Set(ids().map(readRecord).filter((r): r is Record_ => !!r).map((r) => r.reviewerSession));
}

/** Old reviews of a project go: more than KEEP_PER_PROJECT, or older than KEEP_DAYS (a still-waiting one a day younger is kept). */
export function prune(project: string, now = Date.now()): number {
  let n = 0;
  recordsOf(project).forEach((r, i) => {
    const age = now - r.startedAt;
    const old = i >= KEEP_PER_PROJECT || age > KEEP_DAYS * 86_400_000;
    if (!old) return;
    const rv = readReview(r.id);
    if (rv?.status === 'waiting' && age < 2 * 86_400_000) return;
    discard(r.id); n++;
  });
  return n;
}

/** Every project's old reviews (the hourly prune): older than KEEP_DAYS, unless still waiting and under two days old. */
export function pruneAll(now = Date.now()): number {
  let n = 0;
  for (const rec of ids().map(readRecord)) {
    if (!rec || now - rec.startedAt <= KEEP_DAYS * 86_400_000) continue;
    discard(rec.id); n++;
  }
  return n;
}

/** The feature's declared stores: the reviews folder, per project. */
export const stores: FeatureStore[] = [{
  name: 'Second look: each review of a project (its findings, the pinned changes and the Requirements the helper read)',
  where: 'files',
  perProject: true,
  prune: (_ctx, now) => pruneAll(now),
  eraseProject: (_ctx, project) => { for (const r of recordsOf(project)) discard(r.id); },
  exportProject: (_ctx, project) => recordsOf(project).flatMap((r) => {
    const text = readText(path.join(reviewDir(r.id), 'review.md'), MAX_REVIEW_FILE);
    return text ? [{ path: `second-look/${r.id}.md`, data: text }] : [];
  }),
}];
