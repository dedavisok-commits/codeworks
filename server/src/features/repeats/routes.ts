import fs from 'node:fs';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { HttpError } from '../../lib/fsafe.js';
import { nextRuns, parseSchedule } from '../../lib/schedule.js';
import { personRefusal } from '../../lib/personCheck.js';
import { MODELS } from '../../services/sessions.js';
import { featureOn } from '../loader.js';
import { stopRun } from './run.js';
import {
  approvalOf, checkInput, DEFAULT_ACCOUNT_PERCENT, DEFAULT_CAP, DEFAULT_WEEK_PERCENT, warningsFor, MAX_CAP, MAX_JOBS, MAX_PER_PROJECT, MAX_TEXT, MIN_CAP, MIN_INTERVAL_MS, nextDue,
  promptFor, RUN_MODES, type JobFields, type RepeatJob,
} from './job.js';
import { listJobs, newId, saveJobs } from './store.js';

/**
 * The repeating jobs' routes (`/api/repeats...`, behind the login). Every one is the owner's only (lib/personCheck.ts
 * personRefusal: the login and its CSRF token, Apache's device stamp on a connection Apache owns or the clean edition's door, and
 * not a Claude session's programs): a job is the owner's standing word for one message, so a session can neither add, change
 * nor read one. "Can't tell" is a 403 and nothing happens.
 *
 * Adding is two steps so the owner approves exactly what runs: `preview` answers with the full text that will be sent, the
 * next times and an `approval` (a fingerprint of all of it); `add` must send that approval back, and is refused if anything differs.
 */
// The next times start at the stored due time (the timer moves it on the moment it takes a time, so a time just run never
// shows as next); a due time more than a minute old (not yet taken, about to be marked missed) falls back to the schedule.
const nextOf = (j: RepeatJob, now: number): number[] => {
  if (j.paused || j.nextAt === null) return [];
  const s = parseSchedule(j.cron);
  if (j.nextAt >= now - 60_000) return [j.nextAt, ...nextRuns(s, new Date(j.nextAt), 2).map((d) => d.getTime())];
  return nextRuns(s, new Date(now - 60_000), 3).map((d) => d.getTime());
};
const shown = (j: RepeatJob, now: number) => ({ ...j, sends: promptFor(j), next: nextOf(j, now) });

export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const notPerson = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    const no = await personRefusal(ctx, req);
    if (no) { reply.code(403).send({ error: `Only you can use repeating jobs, from your browser. ${no}` }); return true; }
    return false;
  };
  const route = (method: 'get' | 'post' | 'patch' | 'delete', url: string, handler: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) =>
    app[method](url, async (req, reply) => {
      if (await notPerson(req, reply)) return reply;
      try { return await handler(req, reply); } catch (e) {
        if (e instanceof HttpError) return reply.code(e.statusCode).send({ error: e.message });
        throw e;
      }
    });
  const body = (req: FastifyRequest): Record<string, unknown> => (req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {});
  const idOf = (req: FastifyRequest): string => String((req.params as { id?: unknown }).id ?? '').slice(0, 64);

  const facts = () => ({
    models: [...MODELS], modes: [...RUN_MODES], maxPerProject: MAX_PER_PROJECT, maxJobs: MAX_JOBS, minIntervalMinutes: MIN_INTERVAL_MS / 60_000,
    maxText: MAX_TEXT, minCap: MIN_CAP, maxCap: MAX_CAP, defaultCap: DEFAULT_CAP, defaultAccountPercent: DEFAULT_ACCOUNT_PERCENT, defaultWeekPercent: DEFAULT_WEEK_PERCENT,
  });

  /** The jobs (of one project when ?project= is given, else all), newest run last, with what each sends and its next times. */
  route('get', '/api/repeats', async (req) => {
    const asked = (req.query as { project?: unknown }).project;
    let project: string | null = null;
    if (typeof asked === 'string') { try { project = fs.realpathSync(asked); } catch { project = asked; } }
    const now = Date.now();
    const jobs = listJobs(ctx).filter((j) => project === null || j.project === project);
    return { jobs: jobs.map((j) => shown(j, now)), ...facts() };
  });

  /** What adding would do, changing nothing: the exact text sent, the next five times and the approval to send back. */
  route('post', '/api/repeats/preview', async (req) => {
    const now = Date.now();
    const f = checkInput(ctx, body(req) as never, now);
    return { fields: f, sends: promptFor(f), next: nextRuns(parseSchedule(f.cron), new Date(now), 5).map((d) => d.getTime()), approval: approvalOf(f), cron: f.cron, warnings: warningsFor(ctx, f.account, featureOn('fuel-stop'), f.mode) };
  });

  /** Add a job. `approval` must be the one `preview` gave for exactly these values. */
  route('post', '/api/repeats', async (req, reply) => {
    const now = Date.now();
    const b = body(req);
    const f: JobFields = checkInput(ctx, b as never, now);
    if (b.approval !== approvalOf(f)) return reply.code(409).send({ error: 'What you approved is not what was sent. Look at the preview again and add it from there.' });
    const jobs = listJobs(ctx);
    if (jobs.length >= MAX_JOBS) return reply.code(429).send({ error: `CodeWorks keeps at most ${MAX_JOBS} repeating jobs. Delete one first.` });
    if (jobs.filter((j) => j.project === f.project).length >= MAX_PER_PROJECT) return reply.code(429).send({ error: `A project may have at most ${MAX_PER_PROJECT} repeating jobs. Delete one first.` });
    const job: RepeatJob = { id: newId(), ...f, paused: false, addedAt: now, nextAt: nextDue(f.cron, now), runs: [] };
    saveJobs(ctx, [...jobs, job]);
    return shown(job, now);
  });

  /** Pause or resume one: { paused: boolean }. Resuming starts again from the next due time (a time that passed is not run). */
  route('patch', '/api/repeats/:id', async (req, reply) => {
    const id = idOf(req);
    const b = body(req);
    if (typeof b.paused !== 'boolean') return reply.code(400).send({ error: 'Send { paused: true } or { paused: false }.' });
    const jobs = listJobs(ctx);
    const j = jobs.find((x) => x.id === id);
    if (!j) return reply.code(404).send({ error: 'No such repeating job.' });
    j.paused = b.paused;
    if (b.paused) delete j.pausedWhy;
    else { delete j.pausedWhy; j.nextAt = nextDue(j.cron, Date.now()); }
    saveJobs(ctx, jobs);
    return shown(j, Date.now());
  });

  /** Delete one. A run that is open gets Escape; its session is the owner's to end. */
  route('delete', '/api/repeats/:id', async (req, reply) => {
    const id = idOf(req);
    const jobs = listJobs(ctx);
    const gone = jobs.find((x) => x.id === id);
    if (!gone) return reply.code(404).send({ error: 'No such repeating job.' });
    // An open run is stopped with Escape (its token limit goes with the job); its session stays open for the owner to end.
    const open = [...gone.runs].reverse().find((r) => r.status === 'running');
    if (open) await stopRun(ctx, gone, open);
    saveJobs(ctx, listJobs(ctx).filter((x) => x.id !== id)); // read again: the Escape above waited
    return { ok: true };
  });
}
