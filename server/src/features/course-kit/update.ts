import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { readRegularFile } from '../../services/boardWatcher.js';
import { planFileBytes } from '../../services/plan.js';
import { ASSUMPTIONS, COURSE_LIMITS } from './assumptions.js';
import { checkCourse, type AssignmentPlan } from './format.js';
import { readRecord } from './record.js';
import { fetchCourse } from './source.js';

/**
 * "A new version of this assignment exists" (step 5). The course is read again at its newest commit and each file the
 * teacher changed is shown beside the version the student started from and the student's own file now. Nothing is written:
 * the student copies what they want, or asks Claude to (ASSUMPTIONS.updatesApplyAutomatically is false and no code path changes a file).
 */

export interface UpdateFile {
  /** The path in the student's project (or the Plan file's name). */
  path: string;
  /** changed: the teacher's text differs; added: the teacher added it; removed: the teacher took it away. */
  change: 'changed' | 'added' | 'removed';
  /** The teacher's new text (null when removed or not text). */
  theirs: string | null;
  /** The text the student started from (null when the file is new in the update). */
  base: string | null;
  /** The student's own file now (null: none, or too big or not plain text). */
  yours: string | null;
}
export interface UpdateView { newer: boolean; commit: string; baseCommit: string; courseVersion: string; baseVersion: string; files: UpdateFile[]; note: string }

/** The student's project path for each applied file of a plan, and the text the plan holds for it. */
function texts(plan: AssignmentPlan): Map<string, { project: string; text: string }> {
  const m = new Map<string, { project: string; text: string }>();
  if (plan.claudeMd !== null) m.set('CLAUDE.md', { project: 'CLAUDE.md', text: plan.claudeMd });
  if (plan.board !== null) m.set('plan/board.md', { project: '.codeworks/plan/board.md', text: plan.board });
  if (plan.requirements !== null) m.set('plan/requirements.md', { project: '.codeworks/plan/requirements.md', text: plan.requirements });
  if (plan.done !== null) m.set('done.md', { project: '.codeworks/plan/done.md', text: plan.done });
  for (const [p, t] of Object.entries(plan.tree)) m.set(p.startsWith('tests/') ? p : `starter/${p}`, { project: p, text: t });
  for (const [p, t] of Object.entries(plan.skills)) m.set(`skills/${p.slice('.claude/skills/'.length)}`, { project: p, text: t });
  return m;
}

function yoursOf(project: string, rel: string): string | null {
  if (rel === '.codeworks/plan/board.md' || rel === '.codeworks/plan/requirements.md') {
    const b = planFileBytes(project, rel.endsWith('board.md') ? 'board' : 'requirements');
    return b ? b.toString('utf8') : null;
  }
  // Each part of the path is a plain folder: a link planted by a session is never followed.
  let at = project;
  const parts = rel.split('/');
  for (const seg of parts.slice(0, -1)) {
    at = path.join(at, seg);
    try { if (!fs.lstatSync(at).isDirectory()) return null; } catch { return null; }
  }
  const f = path.join(at, parts[parts.length - 1]);
  try { if (!fs.lstatSync(f).isFile()) return null; } catch { return null; }
  const buf = readRegularFile(f, COURSE_LIMITS.fileBytes);
  return buf ? buf.toString('utf8') : null;
}

export async function checkUpdate(ctx: Ctx, project: string): Promise<UpdateView> {
  const rec = readRecord(ctx, project);
  if (!rec) throw Object.assign(new Error('This project was not made from a course assignment'), { statusCode: 404 });
  const latest = await fetchCourse(rec.source, { assignment: rec.id });
  const now = checkCourse(latest.files, rec.id);
  if (!now.ok || !now.plans.length) throw Object.assign(new Error(`The newest version of the course does not pass its check (${now.problems[0] ?? 'no such assignment'})`), { statusCode: 409 });
  if (latest.commit === rec.commit) return { newer: false, commit: latest.commit, baseCommit: rec.commit, courseVersion: now.course!.version, baseVersion: rec.courseVersion, files: [], note: 'You have the newest version.' };
  const theirs = texts(now.plans[0]);
  let baseTexts = new Map<string, { project: string; text: string }>();
  let note = '';
  try {
    const base = await fetchCourse(rec.source, { commit: rec.commit, assignment: rec.id });
    const bc = checkCourse(base.files, rec.id);
    if (bc.ok && bc.plans.length) baseTexts = texts(bc.plans[0]); else note = 'The version you started from no longer passes its check, so only the new version is shown.';
  } catch { note = 'The version you started from is no longer in the course repository, so only the new version is shown.'; }
  const files: UpdateFile[] = [];
  for (const [rel, t] of [...theirs.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const b = baseTexts.get(rel);
    if (b && b.text === t.text) continue;
    files.push({ path: t.project, change: b ? 'changed' : 'added', theirs: t.text, base: b?.text ?? null, yours: yoursOf(project, t.project) });
  }
  for (const [rel, b] of baseTexts) if (!theirs.has(rel)) files.push({ path: b.project, change: 'removed', theirs: null, base: b.text, yours: yoursOf(project, b.project) });
  const shown = files.slice(0, 60);
  return {
    newer: true, commit: latest.commit, baseCommit: rec.commit, courseVersion: now.course!.version, baseVersion: rec.courseVersion, files: shown,
    note: [note, files.length > shown.length ? `${files.length - shown.length} more files changed; the first ${shown.length} are shown.` : '', ASSUMPTIONS.updatesApplyAutomatically ? '' : 'Nothing has been changed in your project.'].filter(Boolean).join(' '),
  };
}
