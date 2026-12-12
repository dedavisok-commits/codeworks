import fs from 'node:fs';

/**
 * Exam mode's flag file on this server: written by the owner's CodeWorks over its one-way SSH as root
 * (homeFeatures/clients/exam.ts, which uses examFlagText below so both sides agree on the shape), and read here. It holds the
 * exam's end time, so the exam ends by itself on this server at that time even when the owner's CodeWorks is down: a flag
 * whose end time has passed counts as no exam. Root's, mode 0644, so the working user can't change it without sudo (and the
 * working user on a client server has sudo: this is a closed-book setting for a supervised room, not exam security).
 *
 *   {"v":1,"mode":"study","startedAt":<ms>,"until":<ms>}
 */

export const EXAM_FLAG_FILE = '/etc/codeworks/exam.json';
/** The longest exam: anything longer is taken for a mistake (and on the owner's side, refused). */
export const EXAM_MAX_MS = 8 * 3_600_000;
const MAX_BYTES = 4096;

export interface ExamFlag { v: 1; mode: 'study'; startedAt: number; until: number }

/** What the flag says now: an exam until a time, or none (with why, when a file is there but isn't used). */
export type ExamState = { on: true; mode: 'study'; startedAt: number; until: number } | { on: false; problem?: string; endedAt?: number };

/** The flag file's text for an exam from `startedAt` to `until` (the owner's side writes exactly this). */
export function examFlagText(startedAt: number, until: number): string {
  const f: ExamFlag = { v: 1, mode: 'study', startedAt: Math.round(startedAt), until: Math.round(until) };
  const why = flagProblem(f);
  if (why) throw new Error(why);
  return `${JSON.stringify(f)}\n`;
}

function flagProblem(f: Partial<ExamFlag>): string | null {
  if (f.v !== 1 || f.mode !== 'study') return 'it is not an exam flag this CodeWorks knows';
  if (!Number.isFinite(f.startedAt) || !Number.isFinite(f.until)) return 'its times are not numbers';
  if (f.until! <= f.startedAt!) return 'it ends before it starts';
  if (f.until! - f.startedAt! > EXAM_MAX_MS) return `it is longer than ${EXAM_MAX_MS / 3_600_000} hours`;
  return null;
}

/** The flag's text read as an exam at `now`. Pure (the file checks are in readExamFlag). */
export function parseExamFlag(text: string, now: number): ExamState {
  if (text.length > MAX_BYTES) return { on: false, problem: 'the exam flag file is too big' };
  let j: unknown;
  try { j = JSON.parse(text); } catch { return { on: false, problem: "the exam flag file isn't readable JSON" }; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { on: false, problem: "the exam flag file isn't an object" };
  const f = j as Partial<ExamFlag>;
  const why = flagProblem(f);
  if (why) return { on: false, problem: `the exam flag file isn't used: ${why}` };
  if (f.until! <= now) return { on: false, endedAt: f.until! };
  // An end time further off than the longest exam (a start time written wrong, or a clock that is off) isn't used.
  if (f.until! - now > EXAM_MAX_MS) return { on: false, problem: `the exam flag file isn't used: it ends more than ${EXAM_MAX_MS / 3_600_000} hours from now` };
  // An exam set to start later than now (a clock that is off) counts from now: it still ends at its end time.
  return { on: true, mode: 'study', startedAt: f.startedAt!, until: f.until! };
}

export interface ReadOpts { file?: string; now?: number; /** Tests: the owner the file must have (default root, uid 0). */ uid?: number }

/**
 * The flag file read and checked: a plain file (never a link), owned by root, writable by its owner only, small. No file:
 * no exam. Never throws.
 */
export function readExamFlag(o: ReadOpts = {}): ExamState {
  const file = o.file ?? EXAM_FLAG_FILE;
  const now = o.now ?? Date.now();
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { on: false };
    return { on: false, problem: `the exam flag file can't be opened (${code ?? 'error'})` };
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { on: false, problem: "the exam flag file isn't a plain file" };
    if (st.uid !== (o.uid ?? 0)) return { on: false, problem: "the exam flag file isn't root's" };
    if (st.mode & 0o022) return { on: false, problem: 'the exam flag file can be changed by others' };
    if (st.size > MAX_BYTES) return { on: false, problem: 'the exam flag file is too big' };
    const buf = Buffer.alloc(st.size);
    fs.readSync(fd, buf, 0, st.size, 0);
    return parseExamFlag(buf.toString('utf8'), now);
  } catch (e) {
    return { on: false, problem: `the exam flag file can't be read (${(e as NodeJS.ErrnoException).code ?? 'error'})` };
  } finally { try { fs.closeSync(fd); } catch { /* closed */ } }
}
