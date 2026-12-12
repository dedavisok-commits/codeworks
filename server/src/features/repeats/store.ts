import crypto from 'node:crypto';
import type { Ctx } from '../../ctx.js';
import { KEEP_RUNS, MAX_CAP, MIN_CAP, RUN_MODES, type RepeatJob, type RepeatRun, type RunMode, type RunStatus } from './job.js';

/**
 * The jobs, kept in CodeWorks' own database (kv, never in a project: a job becomes a message typed in the owner's name, so it
 * must live where no Claude session is told to write; the same reason Up next keeps its lists in CodeWorks' state folder). A
 * record read back is rebuilt field by field, so a damaged or edited one loses what is wrong and never throws.
 */
export const KEY = 'repeats:jobs';

const STATUSES: readonly RunStatus[] = ['running', 'done', 'skipped', 'stopped', 'missed', 'failed'];
const str = (x: unknown, max: number): string | undefined => (typeof x === 'string' && x.length <= max ? x : undefined);
const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);

function runOf(x: unknown): RepeatRun | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  const at = num(r.at);
  if (at === undefined || !STATUSES.includes(r.status as RunStatus)) return null;
  const why = str(r.why, 400), reportedAt = num(r.reportedAt), sessionId = str(r.sessionId, 64), tmux = str(r.tmux, 120), tokens = num(r.tokens), endedAt = num(r.endedAt);
  return { at, status: r.status as RunStatus, ...(why ? { why } : {}), ...(sessionId ? { sessionId } : {}), ...(tmux ? { tmux } : {}), ...(tokens !== undefined ? { tokens } : {}), ...(endedAt !== undefined ? { endedAt } : {}), ...(reportedAt !== undefined ? { reportedAt } : {}) };
}

export function jobOf(x: unknown): RepeatJob | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  const id = str(r.id, 64), project = str(r.project, 4096), name = str(r.name, 200), schedule = str(r.schedule, 200), cron = str(r.cron, 200), text = str(r.text, 20_000), model = str(r.model, 40);
  const addedAt = num(r.addedAt);
  if (!id || !project || !name || !schedule || !cron || !text || !model || addedAt === undefined) return null;
  const cap = num(r.tokenCap), pct = num(r.maxAccountPercent), wk = num(r.maxWeekPercent);
  const pausedWhy = str(r.pausedWhy, 400);
  const tag = str(r.tag, 40);
  return {
    id, project, name, schedule, cron, text, model,
    mode: RUN_MODES.includes(r.mode as RunMode) ? (r.mode as RunMode) : 'manual',
    account: r.account === '2' ? '2' : '1',
    tokenCap: cap !== undefined && cap >= MIN_CAP && cap <= MAX_CAP ? cap : MIN_CAP,
    maxAccountPercent: pct !== undefined && pct >= 1 && pct <= 100 ? pct : 1,
    maxWeekPercent: wk !== undefined && wk >= 1 && wk <= 100 ? wk : 1,
    paused: r.paused === true, ...(pausedWhy ? { pausedWhy } : {}), ...(tag && /^[a-z-]+$/.test(tag) ? { tag } : {}),
    addedAt, nextAt: num(r.nextAt) ?? null,
    runs: (Array.isArray(r.runs) ? r.runs : []).map(runOf).filter((v): v is RepeatRun => !!v).slice(-KEEP_RUNS),
  };
}

export function listJobs(ctx: Ctx): RepeatJob[] {
  const raw = ctx.kv.get<unknown>(KEY, []);
  return (Array.isArray(raw) ? raw : []).map(jobOf).filter((j): j is RepeatJob => !!j);
}
export function saveJobs(ctx: Ctx, jobs: RepeatJob[]): void { ctx.kv.set(KEY, jobs); }
export const newId = (): string => crypto.randomUUID().slice(0, 8);

/** Change one job in place and save; returns it, or undefined when it is gone. */
export function updateJob(ctx: Ctx, id: string, fn: (j: RepeatJob) => void): RepeatJob | undefined {
  const jobs = listJobs(ctx);
  const j = jobs.find((x) => x.id === id);
  if (!j) return undefined;
  fn(j);
  j.runs = j.runs.slice(-KEEP_RUNS);
  saveJobs(ctx, jobs);
  return j;
}
