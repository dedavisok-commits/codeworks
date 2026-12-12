import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { HttpError } from '../../lib/fsafe.js';
import { personRefusal } from '../../lib/personCheck.js';
import { nextRuns, parseSchedule } from '../../lib/schedule.js';
import { featureOn } from '../loader.js';
import { approvalOf, checkInput, nextDue, projectOf, promptFor, warningsFor, MAX_JOBS, MAX_PER_PROJECT, type RepeatJob } from '../repeats/job.js';
import { stopRun } from '../repeats/run.js';
import { listJobs, newId, saveJobs } from '../repeats/store.js';

/**
 * The weekly deep pass (the Security lane's follow-on): one repeating job per project, OFF until the owner turns it on, that
 * once a week opens a session of its own (a helper, on a cheaper model) and has it run Claude's built-in /security-review on the
 * branch and record what it finds with security_finding_add, exactly as the Security check button does. It is not a second list: the
 * findings are the same Security rows. The job is an ordinary repeating job (features/repeats), so the Repeating jobs window lists,
 * pauses and deletes it, and its limits apply: no more than hourly, skipped while the fuel stop is over its ceiling or the account's
 * usage is above the job's level, a token limit, one run at a time, never Bypass.
 *
 * Turning it on is the owner's only and is approved like any repeating job: GET shows the exact text, schedule, model and the guards
 * that will not act, with an approval; POST must send that approval back unchanged. The text is fixed here; nothing is taken from the
 * request except the project and the choice.
 *
 * GET  /api/security-lane/weekly?project=...   { available, on, ..., preview }
 * POST /api/security-lane/weekly               { project, on, approval? }
 */
export const WEEKLY_NAME = 'Weekly security pass';
export const WEEKLY_SCHEDULE = 'weekly on sunday at 3am';
/** A cheaper model than the owner's usual: a weekly pass is routine and recurring. */
export const WEEKLY_MODEL = 'sonnet';
/**
 * Unattended and over code that is untrusted by assumption: plan mode, in which Claude cannot edit files. The recording tool
 * (security_finding_add) works in plan mode, through the bridge's tool.call hook, as Second look's report_findings does.
 */
export const WEEKLY_MODE = 'plan';
/** The marker kept in the job record: the weekly job is found by it (and its name), not by its text. */
export const WEEKLY_TAG = 'security-weekly';
/** A weekly pass is smaller than a repeating job's usual allowance. */
export const WEEKLY_TOKEN_CAP = 5_000_000;

/** What the weekly job sends: fixed words (the job record's text; the repeat adds one line before it saying nobody is watching). */
export function weeklyText(): string {
  return [
    "Review the changes in this project's git branch for security problems with Claude's built-in /security-review command (the command is not on the first line of this message; if you cannot run it, do the same review by reading the branch's changes yourself). Then record what it found in CodeWorks' Error inbox with the security_finding_add tool: one entry per finding, giving a short title, one plain sentence on why it matters, and the file (inside this project) and line when it has them.",
    'Never put code, passwords or keys in an entry: describe the problem in words. When the review is finished, call security_finding_add one last time with reviewed set to true (and an empty findings list if there was nothing to report), so CodeWorks can show when the last check ran.',
    'You are in plan mode and cannot edit files; do not try to. If the review cannot run (no git changes, a question it needs answered), say why in one line and stop.',
  ].join('\n');
}

const fail = (code: number, msg: string) => new HttpError(code, msg);
const isWeekly = (j: Pick<RepeatJob, 'name' | 'tag'>): boolean => j.name === WEEKLY_NAME && j.tag === WEEKLY_TAG;
/** A .git folder, or the .git file of a linked worktree or submodule checkout (the same test as the Security check's). */
const isRepo = (dir: string): boolean => { try { fs.lstatSync(path.join(dir, '.git')); return true; } catch { return false; } };

export default function weeklyRoutes(app: FastifyInstance, ctx: Ctx): void {
  const route = (method: 'get' | 'post', url: string, handler: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) =>
    app[method](url, async (req, reply) => {
      const no = await personRefusal(ctx, req);
      if (no) return reply.code(403).send({ error: `Only you can set up the weekly security pass, from your browser. ${no}` });
      try { return await handler(req, reply); } catch (e) {
        if (e instanceof HttpError) return reply.code(e.statusCode).send({ error: e.message });
        throw e;
      }
    });
  const fields = (project: string, now: number) => checkInput(ctx, { project, name: WEEKLY_NAME, schedule: WEEKLY_SCHEDULE, text: weeklyText(), model: WEEKLY_MODEL, mode: WEEKLY_MODE, tokenCap: WEEKLY_TOKEN_CAP }, now);
  const weeklyOf = (project: string): RepeatJob[] => listJobs(ctx).filter((j) => j.project === project && isWeekly(j));

  route('get', '/api/security-lane/weekly', async (req) => {
    const now = Date.now();
    const project = projectOf(ctx, (req.query as { project?: unknown }).project);
    const f = fields(project, now);
    const j = weeklyOf(project)[0];
    const last = j ? [...j.runs].reverse().find((r) => r.status !== 'running') : undefined;
    return {
      project, available: featureOn('repeats'), git: isRepo(project), on: !!j && !j.paused, paused: !!j?.paused, pausedWhy: j?.pausedWhy ?? null,
      nextAt: j && !j.paused ? j.nextAt : null, last: last ? { at: last.at, status: last.status, why: last.why ?? null } : null,
      preview: { schedule: f.schedule, model: f.model, mode: f.mode, tokenCap: f.tokenCap, sends: promptFor(f), approval: approvalOf(f), next: nextRuns(parseSchedule(f.cron), new Date(now), 3).map((d) => d.getTime()), warnings: warningsFor(ctx, f.account, featureOn('fuel-stop'), f.mode) },
    };
  });

  route('post', '/api/security-lane/weekly', async (req) => {
    const now = Date.now();
    const b = (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;
    const project = projectOf(ctx, b.project);
    if (typeof b.on !== 'boolean') throw fail(400, 'Send { on: true } or { on: false }.');
    if (!featureOn('repeats')) throw fail(409, 'The weekly pass is a repeating job, and Repeating jobs is off. Turn it on in Settings › Features first.');
    if (!b.on) {
      for (const g of weeklyOf(project)) {
        const open = [...g.runs].reverse().find((r) => r.status === 'running');
        if (open) await stopRun(ctx, g, open);
      }
      saveJobs(ctx, listJobs(ctx).filter((j) => !(j.project === project && isWeekly(j))));
      return { on: false };
    }
    if (!isRepo(project)) throw fail(409, "This project isn't a git repository, so there are no branch changes for /security-review to look at. Run `git init` and commit first.");
    const f = fields(project, now);
    if (b.approval !== approvalOf(f)) throw fail(409, 'What you approved is not what would be set up. Look at the preview again and turn it on from there.');
    const jobs = listJobs(ctx);
    const have = jobs.find((j) => j.project === project && isWeekly(j));
    if (have) {
      // A paused job is resumed only for exactly what is shown now: the job on file must be the one the person was shown.
      if (b.approval !== approvalOf(have)) throw fail(409, 'The weekly pass on file is not the one shown (it was changed). Delete it in the Repeating jobs window, then turn it on again from the preview.');
      if (have.paused) { have.paused = false; delete have.pausedWhy; have.nextAt = nextDue(have.cron, now); saveJobs(ctx, jobs); }
      return { on: true, resumed: true };
    }
    if (jobs.length >= MAX_JOBS) throw fail(429, `CodeWorks keeps at most ${MAX_JOBS} repeating jobs. Delete one first.`);
    if (jobs.filter((j) => j.project === project).length >= MAX_PER_PROJECT) throw fail(429, `A project may have at most ${MAX_PER_PROJECT} repeating jobs. Delete one first.`);
    saveJobs(ctx, [...jobs, { id: newId(), ...f, tag: WEEKLY_TAG, paused: false, addedAt: now, nextAt: nextDue(f.cron, now), runs: [] }]);
    return { on: true, resumed: false };
  });
}
