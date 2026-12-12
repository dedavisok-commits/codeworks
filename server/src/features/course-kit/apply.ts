import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { loadPlan } from '../../services/plan.js';
import { restorePoints } from '../../services/restorePoints.js';
import { featureOn } from '../loader.js';
import type { Section } from '../../services/newProject.js';
import type { NewProjectInput, NewProjectPiece } from '../types.js';
import { recipeClaudeMd } from '../recipes/apply.js';
import { writeSkillsPlan } from '../recipes/skillsPlan.js';
import { ASSUMPTIONS } from './assumptions.js';
import { ASSIGNMENT_FILE, checkCourse, type AssignmentPlan } from './format.js';
import { take, type Prepared } from './prepared.js';
import { eraseHandIns, saveRecord, type AssignmentRecord } from './record.js';
import crypto from 'node:crypto';

/** What the New project row sends (POST /api/projects/new body.parts['course-kit']). */
export interface CoursePick { prepared: string; digest: string; skills?: boolean }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

/** The note a student's project carries, under Project notes in its CLAUDE.md. */
export function courseNote(p: Prepared): string {
  const a = p.plan.assignment;
  return [
    `This project is the assignment "${a.title}" of the course "${p.course.name}" (version ${p.course.version}).`,
    ...(a.due ? [`Due: ${a.due}.`] : []),
    `Permission default for this assignment: ${a.permissionMode}.`,
    `Tests are run by CodeWorks when you hand in. ${ASSUMPTIONS.resultWords}`,
  ].join('\n');
}

/** Write a private file inside the new project's .codeworks, through no link, never over a file that is there. */
function writePrivate(dir: string, rel: string, text: string): void {
  let at = dir;
  const parts = rel.split('/');
  for (const seg of parts.slice(0, -1)) {
    at = path.join(at, seg);
    let st: fs.Stats | null = null;
    try { st = fs.lstatSync(at); } catch { /* none */ }
    if (!st) fs.mkdirSync(at, { mode: 0o700 });
    else if (!st.isDirectory()) throw new Error(`${path.relative(dir, at)} is a link or a file, not a folder`);
  }
  fs.writeFileSync(path.join(at, parts[parts.length - 1]), text, { flag: 'wx', mode: 0o600 });
}

/** The files of the plan that were applied, by the path they were read at in the repository (assignment folder removed). */
export function appliedFiles(plan: AssignmentPlan, skills: boolean): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  out[ASSIGNMENT_FILE] = sha(plan.assignmentText);
  if (plan.claudeMd !== null) out['CLAUDE.md'] = sha(plan.claudeMd);
  if (plan.board !== null) out['plan/board.md'] = sha(plan.board);
  if (plan.requirements !== null) out['plan/requirements.md'] = sha(plan.requirements);
  if (plan.done !== null) out['done.md'] = sha(plan.done);
  for (const [p, t] of Object.entries(plan.tree)) out[p.startsWith('tests/') ? p : `starter/${p}`] = sha(t);
  if (skills) for (const [p, t] of Object.entries(plan.skills)) out[`skills/${p.slice('.claude/skills/'.length)}`] = sha(t);
  return out;
}

/** Get assignment: the course kit's part of New project. */
export async function newProjectFromCourse(input: NewProjectInput, ctx: Ctx): Promise<NewProjectPiece | null> {
  const v = input.value;
  if (!isObj(v) || typeof v.prepared !== 'string') throw new Error('pick an assignment and press Show first');
  const prep = take(v.prepared);
  if (!prep) throw new Error('the assignment you looked at was let go after a while (or CodeWorks restarted). Press Show again, then create the project');
  // The same check the preview ran, again over the held text: what is applied is exactly what was shown.
  const again = checkCourse(prep.files, prep.plan.id);
  if (!again.ok) throw new Error(`the assignment does not pass its check (${again.problems[0]})`);
  const plan = again.plans[0];
  if (plan.digest !== prep.plan.digest || plan.digest !== v.digest) throw new Error('the assignment is not the one you were shown. Press Show again');
  const wantSkills = v.skills === true && Object.keys(plan.skills).length > 0;
  const rec: AssignmentRecord = {
    schema: 1, source: prep.source, commit: prep.commit, courseName: prep.course.name, courseVersion: prep.course.version, id: plan.id,
    assignment: plan.assignment, digest: plan.digest, at: Date.now(), files: appliedFiles(plan, wantSkills), skills: wantSkills,
  };
  const claude = plan.claudeMd;
  return {
    tree: { ...plan.tree },
    ...(claude !== null ? { claudeMd: (name: string, chosen: Section[], notes: string) => recipeClaudeMd(claude, name, chosen, notes) } : {}),
    notes: courseNote(prep),
    commitMessage: `Get assignment "${plan.assignment.title}" from the course "${prep.course.name}" (${prep.commit.slice(0, 10)})`,
    after: async (dir: string) => {
      // The record first: Hand in and the update check read it, whatever else fails below.
      saveRecord(ctx, dir, rec);
      const failed: string[] = [];
      const step = async (what: string, fn: () => void | Promise<void>) => { try { await fn(); } catch (e) { failed.push(`${what}: ${(e as Error).message}`); } };
      // Hand-in files left by an earlier project at this path are not this project's: they are never listed or pruned as its own.
      await step('the earlier hand-in files', () => { eraseHandIns(dir); });
      // CodeWorks' own folder never goes into git (so never into a hand-in): git's local ignore list, not a file of the course.
      await step('the ignore list', () => {
        // No git folder (git failed when the project was made): nothing to ignore in, and none is made here.
        const gitDir = fs.lstatSync(path.join(dir, '.git'), { throwIfNoEntry: false });
        if (!gitDir) return;
        if (!gitDir.isDirectory()) throw new Error('.git is not a plain folder');
        const info = path.join(dir, '.git', 'info');
        const ist = fs.lstatSync(info, { throwIfNoEntry: false });
        if (!ist) fs.mkdirSync(info, { mode: 0o755 }); else if (!ist.isDirectory()) throw new Error('.git/info is not a plain folder');
        const f = path.join(info, 'exclude');
        const st = fs.lstatSync(f, { throwIfNoEntry: false });
        if (st && !st.isFile()) throw new Error('.git/info/exclude is not a plain file');
        const cur = st ? fs.readFileSync(f, 'utf8') : '';
        if (!/^\.codeworks\/?$/m.test(cur)) fs.appendFileSync(f, `${cur && !cur.endsWith('\n') ? '\n' : ''}.codeworks/\n`);
      });
      if (wantSkills) await step('skills', async () => { await writeSkillsPlan(dir, plan.skills); });
      if (plan.board !== null) await step('the Plan board', () => { loadPlan(dir, 'board', plan.board!); });
      if (plan.requirements !== null) await step('the requirements', () => { loadPlan(dir, 'requirements', plan.requirements!); });
      // done.md lands beside the Plan files. It only proposes commands: the student approves them in the Done tab before anything runs.
      if (plan.done !== null) await step('done.md', () => { writePrivate(dir, '.codeworks/plan/done.md', plan.done!); });
      // A copy for the student to read. CodeWorks never reads it back (record.ts).
      await step('assignment.json', () => { writePrivate(dir, '.codeworks/assignment.json', `${JSON.stringify({ course: rec.courseName, courseVersion: rec.courseVersion, assignment: rec.id, commit: rec.commit, title: plan.assignment.title, due: plan.assignment.due, points: plan.assignment.points, level: plan.assignment.level, permissionMode: plan.assignment.permissionMode, allowReset: plan.assignment.allowReset, note: 'A copy for you to read. CodeWorks keeps its own record and does not read this file.' }, null, 2)}\n`); });
      // The files as the assignment began are pinned as the project's starter (never pruned). It is the teacher's starting point,
      // so the project's Starter row can reset to it but can't replace it (reset-starter/policy.ts reads CodeWorks' record).
      // replace: a starter left from an earlier attempt at this path (kept 14 days after Delete project) must never stand in for the new one.
      if (featureOn('reset-starter')) await step('the starter', async () => { await restorePoints(ctx).markStarter(dir, { replace: true, text: `The starter of "${plan.assignment.title}"` }); });
      if (failed.length) throw new Error(`Part of the assignment was not put in place: ${failed.join('; ')}`);
    },
  };
}
