import type { Ctx } from '../../ctx.js';
import { cleanFiles, DEFAULT_LEVEL, isLevel, readSetting, type Level } from './levels.js';

/**
 * Where a project's level comes from, and the seam for the per-assignment level (a later phase).
 *
 * How it works now that Course kit is built:
 *  - A course's assignment can name a level and the files Coach protects. Course kit's service calls setAssignmentLevelSource
 *    when it starts, with course-kit/levelSource.ts, which reads CodeWorks' own database record of the assignment (never a file
 *    in the project) and returns { level, files, from } for a project that has an assignment, or null for one that has none.
 *  - An assignment's level wins over the level the person set on the project (the teacher's rule is the clear one), and the
 *    dial says so and refuses to change it from the dial; the project's own level is kept underneath and comes back when the
 *    assignment goes.
 *  - The reader must not read a file the session can edit (the project's own folder, the student's account): an assignment file the
 *    student can change would let the student set their own level. It reads a place only the teacher or CodeWorks writes.
 *  - Until a source is set, no project has an assignment and this file does nothing.
 */
export interface AssignmentLevel { level: Level; files: string[]; /** Plain words for where it came from, e.g. the assignment's name. */ from: string }
export type AssignmentSource = (ctx: Ctx, project: string) => AssignmentLevel | null;

let source: AssignmentSource | null = null;

/** The seam: Course kit sets its reader here (null puts it back to none). Returns the one that was set before. */
export function setAssignmentLevelSource(fn: AssignmentSource | null): AssignmentSource | null {
  const was = source;
  source = fn;
  return was;
}

export interface Resolved { level: Level; files: string[]; source: 'assignment' | 'project' | 'default'; from?: string; setAt?: number }

/** The level in force for a project: the assignment's, else the project's own, else Just do it. A broken source counts as none. */
export function resolveLevel(ctx: Ctx, project: string): Resolved {
  if (source) {
    try {
      const a = source(ctx, project);
      if (a && isLevel(a.level)) return { level: a.level, files: cleanFiles(a.files), source: 'assignment', from: String(a.from ?? '').slice(0, 120) };
    } catch { /* an assignment that cannot be read does not remove the project's own level */ }
  }
  const s = readSetting(ctx.db, project);
  if (s) return { level: s.level, files: s.files, source: 'project', setAt: s.setAt };
  return { level: DEFAULT_LEVEL, files: [], source: 'default' };
}
