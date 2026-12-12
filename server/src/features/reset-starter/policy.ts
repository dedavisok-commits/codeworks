import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { readRecord } from '../course-kit/record.js';

/**
 * Whether Reset to starter may be used on a project: the teacher's setting.
 *
 * A project made by Course kit's Get assignment has CodeWorks' own record (course-kit/record.ts, in its database, which a session in
 * the project can't edit). That record decides: the course's `allowReset` (default true), and the starter is the teacher's starting
 * point, so it can't be marked again or removed (`starterFixed`). The project's own .codeworks/assignment.json is NOT read for such
 * a project. For any other project the file below is the hook, as before.
 *
 * On its own a project allows it: on a student's own project there is no teacher. The teacher's setting arrives with
 * Course kit, which writes `.codeworks/assignment.json` into each project "Get assignment" makes. THE HOOK
 * FOR IDEA 8: that file's boolean field `allowReset` decides; `false` turns resetting off for that assignment, and
 * anything else (no file, no field, a file that can't be read) leaves it allowed. Course kit only has to write the
 * field; nothing here needs to change. (Class policy pack, would bring the setting to many servers.)
 *
 * It is a clear rule, not a lock: the file is in the project's own .codeworks folder, so the student, or any Claude
 * session working in the project, can edit or delete it; and files can still be copied by hand. While it says no, the
 * Starter row can't mark, remove or reset to the starter.
 */
export const ASSIGNMENT_FILE = '.codeworks/assignment.json';
const MAX_BYTES = 64 * 1024;
/** What the row says when the assignment file turns it off (it can't know who wrote the file, so it names the file). */
export const TEACHER_OFF_COURSE = 'Your teacher has turned resetting off for this assignment.';
export const STARTER_FIXED = "This project's starter is your teacher's starting point for the assignment, so it can't be marked again or removed.";
export const TEACHER_OFF = "This project's assignment file (.codeworks/assignment.json) turns resetting off.";

export interface ResetPolicy {
  allowed: boolean;
  /** Shown instead of the button when not allowed. */
  why?: string;
  /** Where the answer came from: the assignment's file, or the default (allowed). */
  from: 'assignment' | 'default' | 'course';
  /** The starter came with the course: it can be reset to, never replaced or removed. */
  starterFixed?: boolean;
}

/** The setting for one project folder (its real path). Never throws. Callers must pass ctx: without it the project's own,
 *  editable file decides, which is only right for a project with no course record. */
export function resetPolicy(real: string, ctx?: Ctx): ResetPolicy {
  if (ctx) {
    let rec: ReturnType<typeof readRecord>;
    try { rec = readRecord(ctx, real); } catch { rec = null; }
    if (rec) return rec.assignment.allowReset === false ? { allowed: false, why: TEACHER_OFF_COURSE, from: 'course', starterFixed: true } : { allowed: true, from: 'course', starterFixed: true };
  }
  try {
    const file = path.join(real, ASSIGNMENT_FILE);
    const dir = fs.lstatSync(path.dirname(file));
    if (dir.isSymbolicLink() || !dir.isDirectory()) return { allowed: true, from: 'default' };
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > MAX_BYTES) return { allowed: true, from: 'default' };
    // Non-blocking (a pipe there never holds CodeWorks up), and checked again on the handle itself.
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let text: string;
    try {
      const fst = fs.fstatSync(fd);
      if (!fst.isFile() || fst.size > MAX_BYTES) return { allowed: true, from: 'default' };
      text = fs.readFileSync(fd, 'utf8');
    } finally { fs.closeSync(fd); }
    const v = JSON.parse(text) as unknown;
    const allow = v && typeof v === 'object' && !Array.isArray(v) ? (v as { allowReset?: unknown }).allowReset : undefined;
    if (allow === false) return { allowed: false, why: TEACHER_OFF, from: 'assignment' };
    if (allow === true) return { allowed: true, from: 'assignment' };
  } catch { /* no file, or not readable: the default */ }
  return { allowed: true, from: 'default' };
}

const SIZE_TTL_MS = 5 * 60_000;
const sizes = new Map<string, { at: number; bytes: number }>();

/** Forget the counted size for a project (after a reset adds a folder). */
export function forgetAsideBytes(real: string): void { sizes.delete(real); }

/**
 * How much the side folders of earlier resets take (bytes, as files' sizes; links count nothing), counted again every
 * 5 minutes or after a reset. Only when .codeworks and the reset folder are plain folders (never through a link: 0
 * otherwise). Never throws.
 */
export function asideBytes(real: string, aside: string, now = Date.now()): number {
  const hit = sizes.get(real);
  if (hit && now - hit.at < SIZE_TTL_MS) return hit.bytes;
  let bytes = 0;
  const plain = (p: string) => { try { const st = fs.lstatSync(p); return st.isDirectory() && !st.isSymbolicLink(); } catch { return false; } };
  const top = path.join(real, aside);
  if (plain(path.dirname(top)) && plain(top)) {
    let seen = 0;
    const stack = [top];
    while (stack.length && seen < 100_000) {
      const d = stack.pop()!;
      let names: fs.Dirent[];
      try { names = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
      for (const n of names) {
        seen++;
        const p = path.join(d, n.name);
        if (n.isDirectory()) stack.push(p);
        else if (n.isFile()) { try { bytes += fs.lstatSync(p).size; } catch { /* gone */ } }
      }
    }
  }
  if (sizes.size > 500) sizes.delete(sizes.keys().next().value as string);
  sizes.set(real, { at: now, bytes });
  return bytes;
}
