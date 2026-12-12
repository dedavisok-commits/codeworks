import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from '../../config.js';
import type { Ctx } from '../../ctx.js';
import type { FeatureStore } from '../types.js';
import type { Assignment } from './format.js';

/**
 * What CodeWorks knows about a project made from a course: in CodeWorks' own database (kv), keyed by the project's
 * real path, never in a file of the project. The project holds a copy (.codeworks/assignment.json) for the student to read;
 * nothing here ever reads it back, because a session in the project can edit it. Hand in, the update check and the Learning
 * dial's per-assignment level (through `readAssignment`) all read THIS record.
 */

export interface AssignmentRecord {
  schema: 1;
  /** The address or folder the course came from. */
  source: string;
  /** The exact commit Get read. */
  commit: string;
  courseName: string;
  courseVersion: string;
  /** The assignment's folder name in the course. */
  id: string;
  assignment: Assignment;
  /** The fingerprint of what was applied (the preview showed the same). */
  digest: string;
  at: number;
  /** sha256 of every course file applied, by the path it was read at in the repository (assignment folder removed). */
  files: Record<string, string>;
  /** The skills were added because the student ticked "add the teacher's skills" after reading them. */
  skills: boolean;
}

const keyOf = (project: string) => `course-kit:project:${crypto.createHash('sha256').update(project).digest('hex').slice(0, 24)}`;

export function saveRecord(ctx: Ctx, project: string, rec: AssignmentRecord): void { ctx.kv.set(keyOf(project), rec); }

export function readRecord(ctx: Ctx, project: string): AssignmentRecord | null {
  const v = ctx.kv.get<unknown>(keyOf(project), null);
  const r = v as Partial<AssignmentRecord> | null;
  if (!r || typeof r !== 'object' || r.schema !== 1 || typeof r.source !== 'string' || typeof r.commit !== 'string' || typeof r.id !== 'string' || !r.assignment || typeof r.assignment.title !== 'string') return null;
  return r as AssignmentRecord;
}

/**
 * The seam for the Learning dial's per-assignment level (server/src/features/learning-dial/assignment.ts): the
 * assignment a project was made from, as CodeWorks recorded it when the student got it. Never read from a project file.
 */
export function readAssignment(ctx: Ctx, project: string): { course: string; id: string; title: string; level: string | null; permissionMode: string; points: number | null; due: string | null } | null {
  const r = readRecord(ctx, project);
  return r ? { course: r.courseName, id: r.id, title: r.assignment.title, level: r.assignment.level, permissionMode: r.assignment.permissionMode, points: r.assignment.points, due: r.assignment.due } : null;
}

/** Where Hand in keeps a project's zips (handin.ts): CodeWorks' state folder, by the project's path. */
export const handInDir = (project: string) => path.join(STATE_DIR, 'course-kit', 'handins', crypto.createHash('sha256').update(project).digest('hex').slice(0, 16));
/** A hand-in file's name: plain, so a download can never reach outside handInDir. */
export const HAND_IN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}\.zip$/;

/**
 * The project's hand-in zips go with its other records: Delete project removes them (each holds the whole git history), and
 * Get assignment clears them for a new project at the same path (apply.ts), so an earlier attempt's files are never listed as its own.
 */
export function eraseHandIns(project: string): void {
  const going = handInsGoing.get(project);
  if (going) going.dropped = true; // a hand-in being made now (it needs no session and can take minutes) keeps nothing
  fs.rmSync(handInDir(project), { recursive: true, force: true });
}

/** The hand-ins being made now, by project (handin.ts). Erasing a project's hand-ins marks its one dropped, so it never writes a zip back. */
export const handInsGoing = new Map<string, { dropped: boolean }>();

export const stores: FeatureStore[] = [{
  name: 'Course kit: which course and assignment a project was made from', where: 'kv',
  perProject: true,
  eraseProject: (ctx, project) => { ctx.kv.set(keyOf(project), null); },
  exportProject: (ctx, project) => { const r = readRecord(ctx, project); return r ? [{ path: 'assignment.json', data: JSON.stringify(r, null, 2) }] : []; },
}, {
  name: 'Course kit: hand-in files made on this server', where: 'files', perProject: true,
  eraseProject: (_ctx, project) => { eraseHandIns(project); },
  exportProject: (_ctx, project) => {
    const dir = handInDir(project);
    let names: string[];
    try { names = fs.readdirSync(dir); } catch { return []; }
    const out: Array<{ path: string; data: Uint8Array }> = [];
    for (const n of names.filter((x) => HAND_IN_NAME.test(x)).sort()) {
      try { const f = path.join(dir, n); if (fs.lstatSync(f).isFile()) out.push({ path: n, data: fs.readFileSync(f) }); } catch { /* gone */ }
    }
    return out;
  },
}, {
  name: 'Course kit: scores and freezes of a course author\'s skills', where: 'files', perProject: false,
  whyNotPerProject: 'A score belongs to a course address and assignment the author scored, not to a project on this server.',
}];
