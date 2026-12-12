import fs from 'node:fs';
import type { Ctx } from '../../ctx.js';
import { setAssignmentLevelSource, type AssignmentLevel, type AssignmentSource } from '../learning-dial/assignment.js';
import { cleanFiles, isLevel } from '../learning-dial/levels.js';
import { readRecord } from './record.js';

/**
 * per-assignment level (the Learning dial's seam, learning-dial/assignment.ts). A project made by Get assignment has CodeWorks'
 * own record of its assignment (record.ts, in the database); when the course named a level, that level is the project's, and the teacher's
 * Coach files with it. The dial then shows it as set by the assignment and refuses to change it from the dial.
 *
 * The reader MUST NOT read a file the session can edit: it reads only the database record, never the project's .codeworks/assignment.json
 * (a copy for the student to read), so a student, or a Claude session in their project, can't set their own level by editing a file.
 * Fail closed in the one way that matters: a record that can't be read, or names something that is not one of the dial's levels, is no
 * assignment level (the project's own level stays, as it does for a project with no course). It is a learning aid and a clear rule, not exam
 * security: the student owns the server.
 */
export const courseLevelSource: AssignmentSource = (ctx: Ctx, project: string): AssignmentLevel | null => {
  let real: string;
  try { real = fs.realpathSync(project); } catch { return null; } // only the real path's record: a stale record at an old path never follows a link
  const rec = readRecord(ctx, real);
  const level = rec?.assignment.level;
  if (!rec || !isLevel(level)) return null;
  let files: string[];
  try { files = cleanFiles(rec.assignment.levelFiles ?? []); } catch { return null; } // files the dial would refuse are no assignment level
  return { level, files, from: rec.assignment.title };
};

/** Start of the Course kit service: the seam gets this reader, and the stop function puts back what was there. */
export function startLevelSource(): () => void {
  const was = setAssignmentLevelSource(courseLevelSource);
  // Put back what was there only while this reader is still the one set: a reader another feature set later stays.
  return () => { const cur = setAssignmentLevelSource(was === courseLevelSource ? null : was); if (cur !== courseLevelSource) setAssignmentLevelSource(cur); };
}
