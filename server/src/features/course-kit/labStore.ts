import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from '../../config.js';
import type { EvalOutcome, EvalPlan } from '../../lib/evalRunner.js';
import type { FeatureStore } from '../types.js';

/** What Check my skill keeps per project: the newest five reports, in the state folder. Light: index.ts imports it for the store list. */
export type LabMode = 'quick' | 'full';
const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
export interface LabReport { at: number; mode: LabMode; runs: number; plan: EvalPlan; skillsDigest: string; casesDigest: string; outcome: EvalOutcome }
const dirFor = () => path.join(STATE_DIR, 'course-kit', 'lab');
const fileFor = (project: string) => path.join(dirFor(), `${sha(project).slice(0, 24)}.json`);
export function labReports(project: string): LabReport[] {
  try { const j = JSON.parse(fs.readFileSync(fileFor(project), 'utf8')) as { reports?: LabReport[] }; return Array.isArray(j.reports) ? j.reports.slice(0, 5) : []; } catch { return []; }
}
export function keepReport(project: string, r: LabReport): void {
  fs.mkdirSync(dirFor(), { recursive: true, mode: 0o700 });
  const f = fileFor(project);
  const tmp = `${f}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ reports: [r, ...labReports(project)].slice(0, 5) }), { mode: 0o600 });
  fs.renameSync(tmp, f);
}
export function eraseLab(project: string): void { try { fs.rmSync(fileFor(project), { force: true }); } catch { /* none */ } }


export const labStore: FeatureStore = {
  name: 'Course kit: the newest checks of a skill-lab project\'s skill', where: 'files', perProject: true,
  eraseProject: (_ctx, project) => eraseLab(project),
  exportProject: (_ctx, project) => { const r = labReports(project); return r.length ? [{ path: 'skill-lab-reports.json', data: JSON.stringify(r, null, 2) }] : []; },
};

/** The teacher's side (mark.ts) keeps two things in the state folder that belong to no project on this server. */
export const markStores: FeatureStore[] = [{
  name: 'Course kit: the teacher\'s inbox of skill-lab hand-ins and their mark runs', where: 'files', perProject: false,
  whyNotPerProject: 'A packet is a student\'s hand-in zip uploaded by the teacher; it came from another server and belongs to no project here. The teacher deletes it on the Mark card.',
}, {
  name: 'Course kit: the teacher\'s held-back cases for a skill-lab assignment', where: 'files', perProject: false,
  whyNotPerProject: 'Held-back cases belong to a course and assignment the teacher marks, not to a project on this server, and never go to a student.',
}];
