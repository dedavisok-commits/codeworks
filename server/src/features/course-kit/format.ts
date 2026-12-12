import crypto from 'node:crypto';
import { parseDone } from '../done-gate/doneFile.js';
import { boardProblem, requirementsProblem } from '../../lib/planFile.js';
import { TREE_LIMITS, projectTreeProblem, treeProblem } from '../../lib/safeTree.js';
import { fileWhy, pathVerdict } from '../recipes/fileRules.js';
import { validateCases, type EvalCase } from '../../lib/evalRunner.js';
import { cleanFiles, isLevel, LEVELS, type Level } from '../learning-dial/levels.js';
import { ASSUMPTIONS, COURSE_LIMITS } from './assumptions.js';

/**
 * The course format. A course is an ordinary git repository:
 *
 *   course.json                    { "schema": 1, "name": "...", "version": "...", "assignments": ["hello", ...] }
 *   <assignment>/assignment.json   { "title": "...", "due": "text", "points": 10, "level": "...", "permissionMode": "default" }
 *   <assignment>/CLAUDE.md         the assignment's rules (becomes the project's CLAUDE.md)
 *   <assignment>/starter/...       starter code, copied to the project's top
 *   <assignment>/tests/...         tests, copied to tests/
 *   <assignment>/plan/board.md and plan/requirements.md    loaded into the Plan window
 *   <assignment>/done.md           what "done" means (the Done tab), shown to the student to approve
 *   <assignment>/skills/<name>/SKILL.md ...   skills (markdown only), copied to .claude/skills/
 *   <assignment>/evals/cases.json   canned prompts that score the skills (for the author's Score; never given to a student)
 *
 * Pure: nothing here reads a file or runs a program. `checkCourse` is the one check that the teacher's checker script, the
 * New project preview and Get assignment all run, over the same text, so what a teacher sees pass is what a student gets.
 */

export const COURSE_FILE = 'course.json';
/** Skill lab: where the student's skill and practice cases live in their project. */
export const LAB_DIR = 'skill-lab';
export const LAB_CASES = `${LAB_DIR}/cases.json`;
export const LAB_SKILLS = `${LAB_DIR}/skills`;
export const ASSIGNMENT_FILE = 'assignment.json';
export const ASSIGNMENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
export const JSON_BYTES = 64 * 1024;
export const SCHEMA = 1;

export interface Course { name: string; version: string; assignments: string[] }
export interface Assignment {
  title: string;
  /** The due date as the teacher wrote it (text, never parsed). */
  due: string | null;
  points: number | null;
  /** Learning dial level for this assignment (one of the dial's five levels), or null for none. The dial reads it from CodeWorks' own record, never from a project file. */
  level: Level | null;
  /** The files the Coach level does not let Claude edit (names from the project's top, with * and **), at most the dial's limit. */
  levelFiles: string[];
  permissionMode: string;
  /** 'skill-lab': the assignment is writing a skill, checked by Check my skill. Anything else is a standard assignment. */
  kind: 'standard' | 'skill-lab';
  /** teacher setting: false turns Reset to starter off for this assignment. Kept in CodeWorks' own record, read from there. */
  allowReset: boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const plain = (s: string) => !/[\u0000-\u001f\u007f]/.test(s);

function readJson(text: string, what: string): Record<string, unknown> | string {
  if (Buffer.byteLength(text, 'utf8') > JSON_BYTES) return `${what} is over ${JSON_BYTES / 1024} KB`;
  let v: unknown;
  try { v = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch (e) { return `${what} is not valid JSON (${(e as Error).message.slice(0, 80)})`; }
  return isObj(v) ? v : `${what} must be a JSON object`;
}

export function parseCourse(text: string): { course: Course; warnings: string[] } | { problem: string } {
  const j = readJson(text, COURSE_FILE);
  if (typeof j === 'string') return { problem: j };
  const warnings: string[] = [];
  if (j.schema !== SCHEMA) return { problem: `${COURSE_FILE} needs "schema": ${SCHEMA}` };
  const name = typeof j.name === 'string' ? j.name.trim() : '';
  if (!name || name.length > 80 || !plain(name)) return { problem: `${COURSE_FILE}: "name" is a short line of text (up to 80 characters)` };
  const version = typeof j.version === 'string' ? j.version.trim() : typeof j.version === 'number' ? String(j.version) : '';
  if (!version || version.length > 40 || !plain(version)) return { problem: `${COURSE_FILE}: "version" is a short text such as "2026.1" (up to 40 characters)` };
  if (!Array.isArray(j.assignments) || !j.assignments.length || j.assignments.length > 100) return { problem: `${COURSE_FILE}: "assignments" is a list of 1 to 100 folder names` };
  const seen = new Set<string>();
  for (const a of j.assignments) {
    if (typeof a !== 'string' || !ASSIGNMENT_ID.test(a)) return { problem: `${COURSE_FILE}: "${String(a).slice(0, 40)}" is not an assignment folder name (letters, digits, - and _, up to 40)` };
    if (seen.has(a.toLowerCase())) return { problem: `${COURSE_FILE}: "${a}" is listed twice` };
    seen.add(a.toLowerCase());
  }
  for (const k of Object.keys(j)) if (!['schema', 'name', 'version', 'assignments', 'description'].includes(k)) warnings.push(`${COURSE_FILE}: "${k}" is not something Course kit knows, so it is ignored`);
  return { course: { name, version, assignments: j.assignments as string[] }, warnings };
}

export function parseAssignment(text: string, id: string): { assignment: Assignment; warnings: string[] } | { problem: string } {
  const at = `${id}/${ASSIGNMENT_FILE}`;
  const j = readJson(text, at);
  if (typeof j === 'string') return { problem: j };
  const warnings: string[] = [];
  const title = typeof j.title === 'string' ? j.title.trim() : '';
  if (!title || title.length > 120 || !plain(title)) return { problem: `${at}: "title" is a short line of text (up to 120 characters)` };
  let due: string | null = null;
  if (j.due !== undefined && j.due !== null) {
    if (typeof j.due !== 'string' || j.due.length > 80 || !plain(j.due)) return { problem: `${at}: "due" is text such as "Friday 5 PM" (up to 80 characters)` };
    due = j.due.trim() || null;
  }
  let points: number | null = null;
  if (j.points !== undefined && j.points !== null) {
    if (typeof j.points !== 'number' || !Number.isFinite(j.points) || j.points < 0 || j.points > 10000) return { problem: `${at}: "points" is a number from 0 to 10000` };
    points = j.points;
  }
  let level: Level | null = null;
  if (j.level !== undefined && j.level !== null) {
    if (!isLevel(j.level)) return { problem: `${at}: "level" is one of ${LEVELS.join(', ')}` };
    level = j.level;
  }
  let levelFiles: string[] = [];
  if (j.levelFiles !== undefined && j.levelFiles !== null) {
    if (!Array.isArray(j.levelFiles)) return { problem: `${at}: "levelFiles" is a list of file names` };
    try { levelFiles = cleanFiles(j.levelFiles); } catch (e) { return { problem: `${at}: "levelFiles": ${(e as Error).message}` }; }
  }
  if (level === 'coach' && !levelFiles.length) warnings.push(`${at}: level coach names no "levelFiles", so Claude is asked to coach but no file is protected`);
  if (levelFiles.length && level !== 'coach') warnings.push(`${at}: "levelFiles" only matters at level coach, so it is ignored`);
  let permissionMode = 'default';
  if (j.permissionMode !== undefined && j.permissionMode !== null) {
    if (typeof j.permissionMode !== 'string' || !ASSUMPTIONS.permissionModes.includes(j.permissionMode)) return { problem: `${at}: "permissionMode" is one of ${ASSUMPTIONS.permissionModes.join(', ')} (a course can never ask for bypass)` };
    permissionMode = j.permissionMode;
  }
  if (j.coordinator === true) warnings.push(`${at}: "coordinator" is ignored: an assignment never starts the two-session coordinator by default`);
  for (const k of Object.keys(j)) if (!['title', 'due', 'points', 'level', 'permissionMode', 'coordinator', 'session', 'kind', 'allowReset', 'levelFiles'].includes(k)) warnings.push(`${at}: "${k}" is not something Course kit knows, so it is ignored`);
  let kind: Assignment['kind'] = 'standard';
  if (j.kind !== undefined && j.kind !== null) {
    if (j.kind !== 'standard' && j.kind !== 'skill-lab') return { problem: `${at}: "kind" is standard or skill-lab` };
    kind = j.kind;
  }
  let allowReset = true;
  if (j.allowReset !== undefined && j.allowReset !== null) {
    if (typeof j.allowReset !== 'boolean') return { problem: `${at}: "allowReset" is true or false` };
    allowReset = j.allowReset;
  }
  return { assignment: { title, due, points, level, levelFiles, permissionMode, kind, allowReset }, warnings };
}

/** Where each file of an assignment folder goes in the student's project. */
export type Dest =
  | { kind: 'tree'; target: string }
  | { kind: 'claudeMd' }
  | { kind: 'board' } | { kind: 'requirements' } | { kind: 'done' }
  | { kind: 'skill'; target: string }
  | { kind: 'assignment' }
  | { kind: 'evals' }
  | { kind: 'unused' };

/** What a file at `rel` inside an assignment folder becomes. */
export function destOf(rel: string): Dest {
  if (rel === ASSIGNMENT_FILE) return { kind: 'assignment' };
  if (rel === 'CLAUDE.md') return { kind: 'claudeMd' };
  if (rel === 'plan/board.md') return { kind: 'board' };
  if (rel === 'plan/requirements.md') return { kind: 'requirements' };
  if (rel === 'done.md') return { kind: 'done' };
  if (rel === 'evals/cases.json') return { kind: 'evals' };
  if (rel.startsWith('starter/') && rel.length > 8) return { kind: 'tree', target: rel.slice(8) };
  if (rel.startsWith('tests/') && rel.length > 6) return { kind: 'tree', target: rel };
  if (rel.startsWith('skills/') && rel.length > 7) return { kind: 'skill', target: `.claude/skills/${rel.slice(7)}` };
  return { kind: 'unused' };
}

/** The paths of an assignment folder that are worth fetching (the loader reads only these). */
export const wanted = (rel: string): boolean => destOf(rel).kind !== 'unused';

export interface AssignmentPlan {
  id: string;
  assignment: Assignment;
  /** The assignment.json text (kept for the record). */
  assignmentText: string;
  claudeMd: string | null;
  /** Files for the first commit: the starter code and the tests. */
  tree: Record<string, string>;
  /** Skills, written after the project exists (markdown only, each passed fileWhy). */
  skills: Record<string, string>;
  board: string | null;
  requirements: string | null;
  done: string | null;
  doneTest: string | null;
  /** The author's eval cases for the skills (checked), or null. Never applied to a student's project. */
  evalCases: EvalCase[] | null;
  /** One fingerprint of the cases' text, kept with a score so it is known which cases it was scored on. */
  casesDigest: string;
  /** Files in the folder that Course kit does not use (shown to the teacher, not an error). */
  unused: string[];
  /** Files left out because of their kind (a picture, an archive), and why not an error. */
  left: string[];
  /** One fingerprint of everything that would be applied: the preview shows it and Get must match it. */
  digest: string;
}

export interface CourseCheck {
  ok: boolean;
  problems: string[];
  warnings: string[];
  course: Course | null;
  plans: AssignmentPlan[];
}

/** Longest CLAUDE.md or skill file: the preview shows the whole text, so nothing longer is applied (routes.ts SHOWN_MAX). */
export const SHOWN_MAX = 20_000;
/** Zero-width, tag (U+E00xx), bidi-control and other invisible characters: text a student can't see but Claude reads. */
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u00ad\u061c\u180e\ufff9-\ufffb]|[\u{e0000}-\u{e007f}]/u;
/** Why Claude's instructions (a CLAUDE.md or a skill) can't be carried, or null. Fail closed: the same file check as everything else, plus these. */
export function instructionsWhy(rel: string, body: string): string | null {
  if (body.length > SHOWN_MAX) return `it is ${body.length} characters; the most shown and applied is ${SHOWN_MAX}`;
  if (INVISIBLE.test(body)) return 'it has invisible characters (zero-width, tag or text-direction controls) that you could not see but Claude would read';
  return fileWhy(rel, body);
}

const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

/**
 * Check a course. `files`: path from the repository's top to text, for course.json and the files of the assignments to check
 * (`only`: one assignment id, or all of them). Every refusal is a plain sentence a teacher can act on.
 */
export function checkCourse(files: Record<string, string>, only?: string, opts: { forbidden?: readonly string[] } = {}): CourseCheck {
  const out: CourseCheck = { ok: false, problems: [], warnings: [], course: null, plans: [] };
  const ct = files[COURSE_FILE];
  if (ct === undefined) { out.problems.push(`There is no ${COURSE_FILE} at the top of the repository`); return out; }
  const pc = parseCourse(ct);
  if ('problem' in pc) { out.problems.push(pc.problem); return out; }
  out.course = pc.course;
  out.warnings.push(...pc.warnings);
  const ids = only === undefined ? pc.course.assignments : pc.course.assignments.filter((a) => a === only);
  if (only !== undefined && !ids.length) { out.problems.push(`The course does not list an assignment named "${only.slice(0, 40)}"`); return out; }
  let total = 0;
  for (const id of ids) {
    const prefix = `${id}/`;
    const mine = Object.entries(files).filter(([p]) => p.startsWith(prefix)).map(([p, t]) => [p.slice(prefix.length), t] as const);
    const at = (p: string) => `${id}/${p}`;
    const text = mine.find(([p]) => p === ASSIGNMENT_FILE)?.[1];
    if (text === undefined) { out.problems.push(`${id}: there is no ${at(ASSIGNMENT_FILE)}`); continue; }
    const pa = parseAssignment(text, id);
    if ('problem' in pa) { out.problems.push(pa.problem); continue; }
    out.warnings.push(...pa.warnings);
    const plan: AssignmentPlan = { id, assignment: pa.assignment, assignmentText: text, claudeMd: null, tree: Object.create(null) as Record<string, string>, skills: Object.create(null) as Record<string, string>, board: null, requirements: null, done: null, doneTest: null, evalCases: null, casesDigest: '', unused: [], left: [], digest: '' };
    const before = out.problems.length;
    const targets = new Set<string>();
    for (const [rel, body] of mine.sort(([a], [b]) => (a < b ? -1 : 1))) {
      const d = destOf(rel);
      total += Buffer.byteLength(body, 'utf8');
      if (d.kind === 'unused') { plan.unused.push(at(rel)); continue; }
      if (d.kind === 'assignment') continue;
      if (d.kind === 'evals') {
        let raw: unknown;
        try { raw = JSON.parse(body); } catch { out.problems.push(`${at(rel)}: not valid JSON`); continue; }
        const v = validateCases(raw, opts.forbidden ?? []);
        if ('problem' in v) out.problems.push(`${at(rel)}: ${v.problem}`); else { plan.evalCases = v.cases; plan.casesDigest = sha(body); }
        continue;
      }
      if (d.kind === 'claudeMd') { const w = instructionsWhy('CLAUDE.md', body); if (w) out.problems.push(`${at(rel)}: ${w}`); else plan.claudeMd = body; continue; }
      if (d.kind === 'board') { const w = boardProblem(body); if (w) out.problems.push(`${at(rel)}: ${w}`); else plan.board = body; continue; }
      if (d.kind === 'requirements') { const w = requirementsProblem(body); if (w) out.problems.push(`${at(rel)}: ${w}`); else plan.requirements = body; continue; }
      if (d.kind === 'done') {
        if (Buffer.byteLength(body, 'utf8') > 64 * 1024) { out.problems.push(`${at(rel)}: over 64 KB`); continue; }
        const r = parseDone(body);
        for (const w of r.warnings) out.warnings.push(`${at(rel)}: ${w}`);
        if (!r.spec.test) out.warnings.push(`${at(rel)}: it names no "test:" command, so Hand in has nothing to run`);
        plan.done = body; plan.doneTest = r.spec.test;
        continue;
      }
      // starter, tests and skills: one check for every file (the recipes' fileWhy), so nothing a recipe refuses comes in by this door.
      const target = d.target;
      const bad = treeProblem({ [target]: body });
      if (bad) { out.problems.push(`${at(rel)}: ${bad}`); continue; }
      if (d.kind === 'tree') {
        const forbidden = projectTreeProblem(target);
        if (forbidden) { out.problems.push(`${at(rel)}: ${forbidden}`); continue; }
      }
      const verdict = pathVerdict(target);
      if ('why' in verdict) {
        if (verdict.quiet) { plan.left.push(at(rel)); continue; }
        out.problems.push(`${at(rel)}: ${verdict.why}`);
        continue;
      }
      if (d.kind === 'skill' && verdict.kind !== 'skill') { out.problems.push(`${at(rel)}: under skills/ only skills (skills/<name>/SKILL.md and its markdown files) are carried`); continue; }
      const why = d.kind === 'skill' ? instructionsWhy(target, body) : fileWhy(target, body);
      if (why) { out.problems.push(`${at(rel)}: ${why}`); continue; }
      if (targets.has(target.toLowerCase())) { out.problems.push(`${at(rel)}: another file of this assignment goes to ${target} too`); continue; }
      targets.add(target.toLowerCase());
      if (d.kind === 'tree') plan.tree[target] = body; else plan.skills[target] = body;
    }
    if (plan.claudeMd === null) out.warnings.push(`${id}: there is no ${at('CLAUDE.md')}, so the student's project gets CodeWorks' standard one`);
    if (plan.evalCases && !Object.keys(plan.skills).length) out.warnings.push(`${id}: evals/cases.json is there but the assignment has no skills, so there is nothing to score`);
    if (!plan.evalCases && Object.keys(plan.skills).length) out.warnings.push(`${id}: the skills have no ${at('evals/cases.json')}, so Score has nothing to run`);
    if (pa.assignment.kind === 'skill-lab' && !plan.tree[LAB_CASES]) out.warnings.push(`${id}: a skill-lab assignment needs starter/${LAB_CASES}, the practice cases the student checks their skill with`);
    if (!Object.keys(plan.tree).length) out.warnings.push(`${id}: there is no starter/ or tests/ folder with files in it`);
    if (Object.keys(plan.tree).length > TREE_LIMITS.files) out.problems.push(`${id}: more than ${TREE_LIMITS.files} files`);
    if (out.problems.length === before) {
      const parts = [text, plan.claudeMd ?? '', plan.board ?? '', plan.requirements ?? '', plan.done ?? '',
        ...Object.entries(plan.tree).sort(([a], [b]) => (a < b ? -1 : 1)).map(([p, t]) => `T\0${p}\0${sha(t)}`),
        ...Object.entries(plan.skills).sort(([a], [b]) => (a < b ? -1 : 1)).map(([p, t]) => `S\0${p}\0${sha(t)}`)];
      plan.digest = sha(parts.map(sha).join('\n'));
    }
    out.plans.push(plan);
  }
  if (total > COURSE_LIMITS.totalBytes) out.problems.push(`More than ${COURSE_LIMITS.totalBytes / 1024 / 1024} MB of text in the assignment${ids.length === 1 ? '' : 's'}`);
  out.ok = out.problems.length === 0;
  return out;
}
