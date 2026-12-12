import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { EVAL_HELD_WHY, evalHeld, takeEvalLock } from '../../lib/evalHold.js';
import { planEval, runEval, validateCases, type Ablation, type EvalCase, type EvalOutcome, type EvalPlan } from '../../lib/evalRunner.js';
import { offLimitsNames, secretPathsFor } from '../../services/mods/review.js';
import type { PluginCost } from '../../services/mods/types.js';
import { SCORE } from './assumptions.js';
import { LAB_CASES, LAB_DIR, LAB_SKILLS, SHOWN_MAX, instructionsWhy } from './format.js';
import { readRecord, type AssignmentRecord } from './record.js';
import { labSkillFileProblem } from './labFiles.js';
import { keepReport, labReports, type LabMode, type LabReport } from './labStore.js';
import { pluginCost, pluginOf, roughAlwaysOn, scoreDeps, writePluginTo } from './scoring.js';
import { makeScratch } from '../../lib/tmpSweep.js';

/**
 * Skill lab: the assignment is writing a skill. The student's skill lives in their project, `skill-lab/skills/<name>/SKILL.md`
 * (markdown only), with practice cases in `skill-lab/cases.json` (the starter brings them). Check my skill packs the skill as a small plugin
 * in a scratch folder and runs the practice cases through lib/evalRunner.ts (held with every real run, one at a time, in the sandbox, on
 * the STUDENT's own login). Quick mode runs each case once with the skill only, to iterate cheaply; full mode runs three times with the skill
 * and again without it, which is the check worth handing in. Runs vary, so the report always says so. The teacher's held-back cases never
 * touch a student's server (mark.ts).
 * Only skills are accepted: anything but markdown under skill-lab/skills, or a skill that fails the course kit's instruction check, stops the check.
 */

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
export const LAB_LIMITS = { files: 30, depth: 4, casesBytes: 64 * 1024 } as const;
const modeOf = (m: unknown): LabMode => (m === 'full' ? 'full' : 'quick');
const planFor = (cases: readonly EvalCase[], mode: LabMode): { plan: EvalPlan; ablation: Ablation } => {
  const ablation: Ablation = mode === 'quick' ? 'none' : 'with-without';
  return { plan: planEval(cases, mode === 'quick' ? 1 : SCORE.runs, ablation), ablation };
};

/** A plain file at `rel` below `project`: every part a real folder, the file a regular file, within `max` bytes. */
function readPlain(project: string, rel: string, max: number): string | null {
  let at = project;
  const parts = rel.split('/');
  for (const seg of parts.slice(0, -1)) {
    at = path.join(at, seg);
    try { if (!fs.lstatSync(at).isDirectory()) return null; } catch { return null; }
  }
  const f = path.join(at, parts[parts.length - 1]!);
  try {
    const st = fs.lstatSync(f);
    if (!st.isFile() || st.size > max) return null;
    return new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(f));
  } catch { return null; }
}

export interface LabRead { skills: Record<string, string>; cases: EvalCase[] | null; problems: string[]; skillsDigest: string; casesDigest: string }

/** The student's skill files and practice cases, checked. Anything wrong is a plain sentence in `problems`; nothing is run on a problem. */
export function readLab(project: string, forbidden: readonly string[] = [...offLimitsNames(), ...secretPathsFor(os.homedir())]): LabRead {
  const out: LabRead = { skills: {}, cases: null, problems: [], skillsDigest: '', casesDigest: '' };
  const root = path.join(project, LAB_SKILLS);
  let count = 0;
  const walk = (dir: string, rel: string, depth: number) => {
    let names: fs.Dirent[];
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of names) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      const shownPath = `${LAB_SKILLS}/${r}`;
      if (e.isSymbolicLink()) { out.problems.push(`${shownPath} is a link; only plain skill files are used`); continue; }
      if (e.isDirectory()) { if (depth >= LAB_LIMITS.depth) out.problems.push(`${shownPath} is too deep`); else walk(path.join(dir, e.name), r, depth + 1); continue; }
      if (!e.isFile()) { out.problems.push(`${shownPath} is not a plain file`); continue; }
      if (++count > LAB_LIMITS.files) { if (count === LAB_LIMITS.files + 1) out.problems.push(`more than ${LAB_LIMITS.files} files under ${LAB_SKILLS}`); continue; }
      const lp = labSkillFileProblem(r);
      if (lp) { out.problems.push(`${shownPath}: ${lp}`); continue; }
      const text = readPlain(project, shownPath, SHOWN_MAX * 2);
      if (text === null) { out.problems.push(`${shownPath} could not be read as text`); continue; }
      const why = instructionsWhy(`.claude/skills/${r}`, text);
      if (why) out.problems.push(`${shownPath}: ${why}`); else out.skills[r] = text;
    }
  };
  walk(root, '', 0);
  if (!Object.keys(out.skills).some((p) => /(^|\/)SKILL\.md$/.test(p)) && !out.problems.length) out.problems.push(`Write your skill as ${LAB_SKILLS}/<a name>/SKILL.md`);
  const ct = readPlain(project, LAB_CASES, LAB_LIMITS.casesBytes);
  if (ct === null) out.problems.push(`There is no readable ${LAB_CASES} (the practice cases)`);
  else {
    let raw: unknown;
    try { raw = JSON.parse(ct); } catch { raw = undefined; out.problems.push(`${LAB_CASES} is not valid JSON`); }
    if (raw !== undefined) { const v = validateCases(raw, forbidden); if ('problem' in v) out.problems.push(`${LAB_CASES}: ${v.problem}`); else { out.cases = v.cases; out.casesDigest = sha(ct); } }
  }
  out.skillsDigest = sha(JSON.stringify(Object.entries(out.skills).sort()));
  return out;
}

/* ------------------------------------------------ what is kept ------------------------------------------------ */

export type { LabReport } from './labStore.js';

/** The report a hand-in carries: the newest FULL check, said plainly when it is not of the skill as it stands now; else the newest of any kind. */
export function reportForHandIn(project: string): { report: LabReport | null; matchesNow: boolean | null; note: string } {
  const all = labReports(project);
  const now = (() => { try { return readLab(project); } catch { return null; } })();
  const full = all.find((r) => r.mode === 'full' && r.outcome.ok);
  const pick = full ?? all.find((r) => r.outcome.ok) ?? null;
  if (!pick) return { report: null, matchesNow: null, note: 'No finished check of the skill is on this server.' };
  const matchesNow = now ? pick.skillsDigest === now.skillsDigest && pick.casesDigest === now.casesDigest : null;
  const note = [pick.mode === 'full' ? '' : 'Only a quick check (the skill alone, one run) was made: it does not show the skill beats no skill.', matchesNow === false ? 'The skill or the cases changed after this check.' : ''].filter(Boolean).join(' ');
  return { report: pick, matchesNow, note };
}

/* ------------------------------------------------ student routes' logic ------------------------------------------------ */

export interface LabEstimate { mode: LabMode; skills: string[]; cases: number; plan: EvalPlan; cost: PluginCost; rough: number; fat: boolean; maxCostUsd: number; held: string | null; problems: string[] }

function recordOf(ctx: Ctx, project: string): AssignmentRecord {
  const rec = readRecord(ctx, project);
  if (!rec || rec.assignment.kind !== 'skill-lab') throw bad(404, 'This project was not made from a skill-lab assignment');
  return rec;
}

export async function labEstimate(ctx: Ctx, project: string, mode: unknown): Promise<LabEstimate> {
  const rec = recordOf(ctx, project);
  const m = modeOf(mode);
  const lab = readLab(project);
  const cases = lab.cases ?? [];
  const { plan } = planFor(cases, m);
  const cost = lab.problems.length || !Object.keys(lab.skills).length ? ({ parsed: false, alwaysOn: null, qualifier: '~', inventory: null, components: [], claudeVersion: null, line: 'Cost not available: fix the problems first', chip: 'cost not available', why: 'fix the problems first' } satisfies PluginCost) : await pluginCost(scoreDeps(ctx), pluginOf(rec.assignment.title, lab.skills));
  const rough = roughAlwaysOn({ skills: lab.skills });
  const fig = cost.alwaysOn ?? rough;
  return { mode: m, skills: Object.keys(lab.skills), cases: cases.length, plan, cost, rough, fat: fig >= SCORE.fatTokens, maxCostUsd: SCORE.maxCostUsd, held: evalHeld() ? EVAL_HELD_WHY : null, problems: lab.problems };
}

interface Running { project: string; startedAt: number; plan: EvalPlan; mode: LabMode; ac: AbortController; done: Promise<void> }
let running: Running | null = null;
export const labStatus = (ctx: Ctx, project: string) => {
  const rec = recordOf(ctx, project);
  const lab = readLab(project);
  return {
    assignment: rec.assignment.title, held: evalHeld() ? EVAL_HELD_WHY : null, skills: Object.keys(lab.skills), cases: lab.cases?.length ?? 0, problems: lab.problems,
    running: running && running.project === project ? { startedAt: running.startedAt, mode: running.mode, plan: running.plan } : null, reports: labReports(project).slice(0, 3),
  };
};
export const labCancel = (project?: string): void => { if (running && (!project || running.project === project)) running.ac.abort(); };
export async function labIdle(): Promise<void> { while (running) await new Promise((r) => setTimeout(r, 10)); }

/** Starts Check my skill and returns at once. The press of the button is the student's say-so for their own skill; `confirmRuns` is the count they were shown. */
export async function labCheck(ctx: Ctx, project: string, i: { mode: unknown; confirmRuns: unknown }): Promise<{ running: true; plan: EvalPlan; mode: LabMode }> {
  if (evalHeld()) throw bad(409, EVAL_HELD_WHY);
  const rec = recordOf(ctx, project);
  const mode = modeOf(i.mode);
  const lab = readLab(project);
  if (lab.problems.length) throw bad(409, `Not checked: ${lab.problems[0]}`);
  const { plan, ablation } = planFor(lab.cases!, mode);
  if (i.confirmRuns !== plan.agentRuns) throw bad(409, `The count changed: this would be ${plan.agentRuns} runs. Look at it again and press Check.`);
  const release = takeEvalLock('lab');
  if (!release) throw bad(409, 'A test is already running (a score, a mod test or another check). Wait for it.');
  const d = scoreDeps(ctx);
  const ac = new AbortController();
  let finish!: () => void;
  const done = new Promise<void>((r) => { finish = r; });
  const now: Running = { project, startedAt: d.now(), plan, mode, ac, done };
  running = now;
  void (async () => {
    let out: EvalOutcome;
    let scratch = '';
    try {
      // Made inside the try: a full temp space is a failed run, never an unhandled rejection that ends CodeWorks with the lock held.
      scratch = makeScratch('cw-skilllab-');
      const env = await d.env();
      const pluginDir = path.join(scratch, 'plugin');
      fs.mkdirSync(pluginDir, { mode: 0o700 }); writePluginTo(pluginDir, pluginOf(rec.assignment.title, lab.skills));
      out = await runEval({
        sourceDir: pluginDir, cases: lab.cases!, runs: plan.runs, ablation, maxCostUsd: SCORE.maxCostUsd, scratchRoot: path.join(scratch, 'work'), env, signal: ac.signal,
        timeoutMs: Math.min(2 * 3600_000, 600_000 + plan.agentRuns * 300_000), run: d.run,
      });
    } catch (e) { out = { ok: false, why: `It couldn't be run: ${String((e as Error)?.message ?? e).slice(0, 160)}` }; }
    finally { if (scratch) try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* temp */ } }
    try { keepReport(project, { at: d.now(), mode, runs: plan.runs, plan, skillsDigest: lab.skillsDigest, casesDigest: lab.casesDigest, outcome: out }); } catch { /* the next check tries again */ }
    if (running === now) running = null;
    release();
    finish();
  })();
  return { running: true, plan, mode };
}

export { LAB_DIR };
export type { LabMode };
