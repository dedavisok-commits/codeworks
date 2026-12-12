import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { STATE_DIR } from '../../config.js';
import { EVAL_HELD_WHY, evalHeld, takeEvalLock } from '../../lib/evalHold.js';
import { planEval, runEval, type EvalCase, type EvalOutcome, type EvalPlan, type EvalRun } from '../../lib/evalRunner.js';
import { accountEnv } from '../../services/accounts.js';
import { defaultRunClaude, defaultRunDetails } from '../../services/mods/index.js';
import { credentialsFile } from '../../services/mods/evalSandbox.js';
import { parseCost, notAvailable } from '../../services/mods/plainCalls.js';
import type { PluginCost, RunClaude } from '../../services/mods/types.js';
import { offLimitsNames, secretPathsFor } from '../../services/mods/review.js';
import { featureOn } from '../loader.js';
import { SCORE } from './assumptions.js';
import { checkCourse, type AssignmentPlan } from './format.js';
import { fetchCourse, normaliseSource } from './source.js';
import { makeScratch } from '../../lib/tmpSweep.js';

/**
 * Course skills with evals. The author presses Score: the course's skills are packed as a tiny plugin in a scratch folder,
 * their always-on cost is read (`claude plugin details`, no model call), the cases the author wrote (evals/cases.json) are run
 * with and without the skills by lib/evalRunner.ts (the same runner the mod tests use: bubblewrap required, the fixed command, only
 * the zero-cost graders), and a short summary is kept. Freezing a course version needs a score that did not drop, or the author's
 * own say-so; the freeze is a pin to one exact commit. Eval runs are real model calls on the AUTHOR's login; tests here use a
 * stand-in `run`, and no real eval is run while building.
 */

export const PLUGIN_NAME = 'course-skills';
const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

/** Test seams: the command runners. */
export interface ScoreDeps {
  run: EvalRun;
  /** Claude Code's runner under the run (a stand-in in tests); the default `run` mounts the login of the account in the env it is given. */
  claude: RunClaude;
  details: (pluginDir: string, name: string, o: { cwd: string; signal?: AbortSignal }) => Promise<{ code: number | null; stdout: string; stderr: string }>;
  home: string;
  env: () => Promise<NodeJS.ProcessEnv>;
  now: () => number;
}
let overrides: Partial<ScoreDeps> = {};

/**
 * The run: Claude Code in the sandbox with the login file of the account whose environment it is given (the preferred account's
 * CLAUDE_CONFIG_DIR, built once in `env`), never the server's own account.
 */
export function makeRun(home: string, claude: RunClaude = defaultRunClaude): EvalRun {
  return (args, { sandbox, ...o }) => claude(args, { ...o, ...(sandbox ? { sandbox: { work: sandbox.work, credentials: credentialsFile(o.env ?? {}, home) } } : {}) });
}
export function setScoreDepsForTests(o: Partial<ScoreDeps>): void { overrides = o; }
export function scoreDeps(ctx: Ctx): ScoreDeps {
  const home = overrides.home ?? os.homedir();
  return {
    claude: overrides.claude ?? defaultRunClaude,
    run: overrides.run ?? makeRun(home, overrides.claude ?? defaultRunClaude),
    details: overrides.details ?? defaultRunDetails,
    home,
    env: overrides.env ?? (async () => {
      const e: NodeJS.ProcessEnv = { HOME: home, PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: process.env.LANG ?? 'C.UTF-8' };
      const acc = accountEnv(await ctx.sessions.preferredAccount());
      if (acc?.CLAUDE_CONFIG_DIR) e.CLAUDE_CONFIG_DIR = acc.CLAUDE_CONFIG_DIR;
      return e;
    }),
    now: overrides.now ?? Date.now,
  };
}

/** The skills of an assignment as a plugin: `.claude-plugin/plugin.json` and `skills/<name>/...`. */
export function skillsPlugin(plan: AssignmentPlan): Record<string, string> {
  const files: Record<string, string> = {
    '.claude-plugin/plugin.json': `${JSON.stringify({ name: PLUGIN_NAME, version: '0.0.0', description: `The skills of the assignment "${plan.assignment.title}"` }, null, 2)}\n`,
  };
  for (const [p, t] of Object.entries(plan.skills)) files[`skills/${p.slice('.claude/skills/'.length)}`] = t;
  return files;
}

function writePlugin(dir: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const f = path.join(dir, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    fs.writeFileSync(f, text, { mode: 0o600, flag: 'wx' });
  }
}

/** A rough local figure (4 characters a token) of what the skills' names and descriptions add to every turn, for when Claude Code's own figure is not available. */
export function roughAlwaysOn(plan: { skills: Record<string, string> }): number {
  let chars = 0;
  for (const [p, t] of Object.entries(plan.skills)) {
    if (!/SKILL\.md$/.test(p)) continue;
    const fm = /^---\n([\s\S]{0,4000}?)\n---/.exec(t)?.[1] ?? '';
    chars += fm.length;
  }
  return Math.ceil(chars / 4);
}

/** What a plugin's files add to every turn: Claude Code's own figure (no model call), or why it isn't available. */
export async function pluginCost(d: ScoreDeps, files: Record<string, string>): Promise<PluginCost> {
  const scratch = makeScratch('cw-skillcost-');
  try {
    const pluginDir = path.join(scratch, 'plugin');
    fs.mkdirSync(pluginDir, { mode: 0o700 }); writePlugin(pluginDir, files);
    const cwd = path.join(scratch, 'cwd'); fs.mkdirSync(cwd, { mode: 0o700 });
    try { const r = await d.details(pluginDir, PLUGIN_NAME, { cwd }); return r.code === 0 ? parseCost(r.stdout) : notAvailable(r.stderr.trim().slice(0, 120) || `exit ${r.code}`); }
    catch (e) { return notAvailable(String((e as Error).message).slice(0, 120)); }
  } finally { try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* temp */ } }
}

/** A plugin of skills kept by their path under skills/ (`<name>/SKILL.md`): `.claude-plugin/plugin.json` and `skills/...`. */
export function pluginOf(title: string, skills: Record<string, string>): Record<string, string> {
  const files: Record<string, string> = { '.claude-plugin/plugin.json': `${JSON.stringify({ name: PLUGIN_NAME, version: '0.0.0', description: title.slice(0, 120) }, null, 2)}\n` };
  for (const [p, t] of Object.entries(skills)) files[`skills/${p}`] = t;
  return files;
}
export const writePluginTo = writePlugin;

export interface Prepared { plan: AssignmentPlan; commit: string; skillFiles: number; cases: EvalCase[] }
export interface ScoreEstimate {
  commit: string; assignment: string; title: string; skillFiles: number; cases: number; plan: EvalPlan;
  /** Claude Code's own always-on figure, or the reason it is not available; `rough` is the local estimate. */
  cost: PluginCost; rough: number; fat: boolean; maxCostUsd: number;
  /** Why Score can't run now (the shared hold), or null. */
  held: string | null;
  previous: { commit: string; score: number | null } | null;
}

/** Fetch, check and unpack what a Score would run, or say plainly why not. */
async function prepare(source: unknown, assignment: unknown, commit: unknown): Promise<Prepared> {
  if (typeof assignment !== 'string') throw bad(400, 'Pick an assignment');
  const f = await fetchCourse(source, { assignment, ...(typeof commit === 'string' && commit ? { commit } : {}) });
  const c = checkCourse(f.files, assignment, { forbidden: [...offLimitsNames(), ...secretPathsFor(os.homedir())] });
  const problems = [...f.problems, ...c.problems];
  if (problems.length || !c.plans.length) throw bad(409, `The assignment does not pass its check: ${problems[0] ?? 'no such assignment'}`);
  const plan = c.plans[0];
  if (!Object.keys(plan.skills).length) throw bad(409, 'This assignment has no skills to score');
  if (!plan.evalCases) throw bad(409, `Add ${assignment}/evals/cases.json: canned prompts with checks, so Score has something to run`);
  return { plan, commit: f.commit, skillFiles: Object.keys(plan.skills).length, cases: plan.evalCases };
}

/** The numbers shown before anything is run: the runs, Claude Code's always-on figure, and the last score of this course. */
export async function estimate(ctx: Ctx, source: unknown, assignment: unknown, commit: unknown, runs: unknown): Promise<ScoreEstimate> {
  const d = scoreDeps(ctx);
  const p = await prepare(source, assignment, commit);
  const plan = planEval(p.cases, Number(runs) || SCORE.runs);
  const cost = await pluginCost(d, skillsPlugin(p.plan));
  const rough = roughAlwaysOn(p.plan);
  const fig = cost.alwaysOn ?? rough;
  const last = history(normaliseSource(source), p.plan.id).find((h) => h.outcome.ok && !h.outcome.summary.partial) ?? null;
  return {
    commit: p.commit, assignment: p.plan.id, title: p.plan.assignment.title, skillFiles: p.skillFiles, cases: p.cases.length, plan, cost, rough, fat: fig >= SCORE.fatTokens, maxCostUsd: SCORE.maxCostUsd, held: evalHeld() ? EVAL_HELD_WHY : null,
    previous: last ? { commit: last.commit, score: last.outcome.ok ? last.outcome.summary.overallScore : null } : null,
  };
}

/* ------------------------------------------------ what is kept ------------------------------------------------ */

export interface ScoreRecord { at: number; commit: string; casesDigest: string; skillsDigest: string; runs: number; plan: EvalPlan; outcome: EvalOutcome; rough: number }
export interface FreezeRecord { at: number; commit: string; score: number | null; overridden: boolean; why: string }
const dirFor = () => path.join(STATE_DIR, 'course-kit', 'scores');
const keyOf = (source: string, assignment: string) => sha(`${source}\0${assignment}`).slice(0, 24);
const fileOf = (source: string, assignment: string) => path.join(dirFor(), `${keyOf(source, assignment)}.json`);
interface Kept { scores: ScoreRecord[]; freezes: FreezeRecord[] }
function readKept(source: string, assignment: string): Kept {
  try {
    const j = JSON.parse(fs.readFileSync(fileOf(source, assignment), 'utf8')) as Partial<Kept>;
    return { scores: Array.isArray(j.scores) ? j.scores.slice(0, SCORE.keep) : [], freezes: Array.isArray(j.freezes) ? j.freezes.slice(0, SCORE.keep) : [] };
  } catch { return { scores: [], freezes: [] }; }
}
function writeKept(source: string, assignment: string, k: Kept): void {
  fs.mkdirSync(dirFor(), { recursive: true, mode: 0o700 });
  const f = fileOf(source, assignment);
  const tmp = `${f}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ scores: k.scores.slice(0, SCORE.keep), freezes: k.freezes.slice(0, SCORE.keep) }), { mode: 0o600 });
  fs.renameSync(tmp, f);
}
export const history = (source: string, assignment: string): ScoreRecord[] => readKept(source, assignment).scores;
export const freezes = (source: string, assignment: string): FreezeRecord[] => readKept(source, assignment).freezes;

/* ------------------------------------------------ running ------------------------------------------------ */

interface Now { key: string; startedAt: number; plan: EvalPlan; ac: AbortController; done: Promise<void> }
let running: Now | null = null;
/** Why a Score or a mark run is refused when Course kit went off while it was starting. */
export const OFF_WHILE_STARTING = 'Course kit was turned off while this was starting, so nothing was run.';
export const scoreStatus = (rawSource: string, assignment: string) => withSource(rawSource, (source) => ({
  held: evalHeld() ? EVAL_HELD_WHY : null,
  running: running && running.key === keyOf(source, assignment) ? { startedAt: running.startedAt, plan: running.plan } : null,
  last: history(source, assignment)[0] ?? null,
  freezes: freezes(source, assignment).slice(0, 3),
}));
function withSource<T>(raw: string, f: (source: string) => T): T { return f(normaliseSource(raw)); }
export function scoreCancel(): void { running?.ac.abort(); }
export async function scoreIdle(): Promise<void> { while (running) await new Promise((r) => setTimeout(r, 10)); }

/**
 * Starts a Score and returns at once. `confirmRuns` must be the count the author was shown; `iWroteThese` is the author saying the
 * skills are theirs (the command is given --trust-plugin, which Claude Code asks about the first time).
 */
export async function scoreStart(ctx: Ctx, i: { source: unknown; assignment: unknown; commit: unknown; runs: unknown; confirmRuns: unknown; iWroteThese: unknown }): Promise<{ running: true; plan: EvalPlan; commit: string }> {
  // First, before anything is fetched, packed or run: the one hold on real behaviour-test runs (lib/evalHold.ts).
  if (evalHeld()) throw bad(409, EVAL_HELD_WHY);
  if (i.iWroteThese !== true) throw bad(400, 'Say that you wrote these skills: the test runs them with your Claude login.');
  const release = takeEvalLock('course');
  if (!release) throw bad(409, 'A test is already running (a score or a mod test). Wait for it.');
  const d = scoreDeps(ctx);
  let p: Prepared;
  try { p = await prepare(i.source, i.assignment, i.commit); } catch (e) { release(); throw e; }
  // Turning the feature off cancels only a run already started: one switched off while its course was read never starts.
  if (!featureOn('course-kit')) { release(); throw bad(409, OFF_WHILE_STARTING); }
  const plan = planEval(p.cases, Number(i.runs) || SCORE.runs);
  if (i.confirmRuns !== plan.agentRuns) { release(); throw bad(409, `The count changed: this would be ${plan.agentRuns} runs. Look at it again and press Score.`); }
  const source = normaliseSource(i.source);
  const key = keyOf(source, p.plan.id);
  const ac = new AbortController();
  let finish!: () => void;
  const done = new Promise<void>((r) => { finish = r; });
  const now: Now = { key, startedAt: d.now(), plan, ac, done };
  running = now;
  void (async () => {
    let out: EvalOutcome;
    let scratch = '';
    try {
      // Made inside the try: a full temp space is a failed run, never an unhandled rejection that ends CodeWorks with the lock held.
      scratch = makeScratch('cw-skillscore-');
      const env = await d.env();
      const pluginDir = path.join(scratch, 'plugin');
      fs.mkdirSync(pluginDir, { mode: 0o700 }); writePlugin(pluginDir, skillsPlugin(p.plan));
      out = await runEval({
        sourceDir: pluginDir, cases: p.cases, runs: plan.runs, maxCostUsd: SCORE.maxCostUsd, scratchRoot: path.join(scratch, 'work'), env, signal: ac.signal,
        timeoutMs: Math.min(2 * 3600_000, 600_000 + plan.agentRuns * 300_000), run: d.run,
      });
    } catch (e) { out = { ok: false, why: `It couldn't be run: ${String((e as Error)?.message ?? e).slice(0, 160)}` }; }
    finally { if (scratch) try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* temp */ } }
    try {
      const k = readKept(source, p.plan.id);
      k.scores.unshift({ at: d.now(), commit: p.commit, casesDigest: p.plan.casesDigest, skillsDigest: sha(JSON.stringify(Object.entries(p.plan.skills).sort())), runs: plan.runs, plan, outcome: out, rough: roughAlwaysOn(p.plan) });
      writeKept(source, p.plan.id, k);
    } catch { /* the status still shows nothing new; the next Score tries again */ }
    if (running === now) running = null;
    release();
    finish();
  })();
  return { running: true, plan, commit: p.commit };
}

/* ------------------------------------------------ freezing ------------------------------------------------ */

export interface FreezeResult { frozen: true; commit: string; score: number | null; overridden: boolean; why: string }
/**
 * Freeze a course version: pin one exact commit. It needs a finished score of that commit (and of the cases as they are) that did not
 * fall below the last frozen one by more than SCORE.dropTolerance. Without that the author's own `override` is required, and the freeze is
 * recorded as overridden. Fail closed: a missing, unfinished, failed or unreadable score counts as "no good score".
 */
export async function freeze(ctx: Ctx, i: { source: unknown; assignment: unknown; commit: unknown; override: unknown }): Promise<FreezeResult> {
  const p = await prepare(i.source, i.assignment, i.commit);
  const source = normaliseSource(i.source);
  const k = readKept(source, p.plan.id);
  const mine = k.scores.find((s) => s.commit === p.commit);
  const last = k.freezes[0] ?? null;
  const reasons: string[] = [];
  let score: number | null = null;
  if (!mine) reasons.push('this version has not been scored');
  else if (!mine.outcome.ok) reasons.push(`its score did not finish (${mine.outcome.why})`);
  else if (mine.outcome.summary.partial || mine.outcome.summary.overallScore === null) reasons.push('its score is unfinished');
  else {
    score = mine.outcome.summary.overallScore;
    if (mine.casesDigest !== p.plan.casesDigest) reasons.push('the cases changed since it was scored');
    if (last && last.score !== null && score < last.score - SCORE.dropTolerance) reasons.push(`the score fell from ${Math.round(last.score * 100)}% to ${Math.round(score * 100)}%`);
  }
  const overridden = reasons.length > 0;
  if (overridden && i.override !== true) throw bad(409, `Not frozen: ${reasons.join('; ')}. Freeze anyway only if you have read the results and mean it.`);
  const rec: FreezeRecord = { at: scoreDeps(ctx).now(), commit: p.commit, score, overridden, why: reasons.join('; ') };
  k.freezes.unshift(rec);
  writeKept(source, p.plan.id, k);
  return { frozen: true, commit: p.commit, score, overridden, why: rec.why };
}
