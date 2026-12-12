import type { Ctx } from '../../ctx.js';
import type { SessionView } from '../../lib/state.js';
import { limitsOf } from '../../services/accountLimits.js';
import { reportedBack } from '../../services/helperEnd.js';
import { tokenUsage } from '../../services/tokenUsage.js';
import { fuelHoldAccount } from '../fuel-stop/hold.js';
import { featureOn } from '../loader.js';
import { nextDue, projectOf, promptFor, type RepeatJob, type RepeatRun } from './job.js';
import { listJobs, updateJob } from './store.js';

/**
 * Runs the repeating jobs. CodeWorks' own timer, every 30 seconds while the feature is on: no cron entry and no
 * systemd timer. For each job:
 *  - a run that is open is followed until its session closes: it is marked reported when the session first finishes a turn, and
 *    keeps being counted (and limited) after that; at the token limit the session's pane gets Escape; a run that ended without
 *    reporting, or has been open for hours, fails (the job then pauses itself: it may be waiting on a question);
 *  - a job that is due runs once. Runs are skipped, never stacked: one still open (this job's or any other job's) skips it, and a
 *    due time CodeWorks missed (it was stopped, or this feature was switched off) is recorded as missed, not run late. A run is also skipped while the fuel stop is
 *    over its ceiling and while the account's 5-hour or weekly window is at or above the job's level.
 * Every write goes through updateJob (it re-reads the list), so an owner's Delete, Pause or Add made while a start is under way is
 * never undone. A due time is claimed and its `running` run written BEFORE the session starts, so a crash cannot start a second
 * session for the same time; the session id is added once the start answers.
 * Each run starts a new session, as a helper of the job (StartOptions.repeat), in the job's own project (the real path that was
 * approved). It never resumes, wakes or types into a session that exists.
 */

export const TICK_MS = 30_000;
/** A due time more than this late counts as missed. */
export const LATE_GRACE_MS = 5 * 60_000;
/** A run open this long without reporting back is given up on: the job pauses. */
export const STUCK_MS = 3 * 3600_000;
/** The Security lane's weekly pass (security-lane/weekly.ts WEEKLY_TAG; not imported, as that file imports this one). */
const SECURITY_WEEKLY_TAG = 'security-weekly';
/** A run that reported back is let go (no longer followed) this long after, if its session is still open. */
export const FOLLOW_AFTER_REPORT_MS = 30 * 60_000;
/** A `running` run that never got a session id is failed after this long. */
export const NO_SESSION_MS = 15 * 60_000;
/** This many failed runs in a row pause the job. */
export const FAILS_TO_PAUSE = 3;

type Clock = () => number;
const words = (n: number) => n.toLocaleString('en-US');
const openRun = (j: RepeatJob): RepeatRun | undefined => [...j.runs].reverse().find((r) => r.status === 'running');

/** The run's session now: by id, or (after a /clear gave it a new id) by the helper record of this job. */
function sessionOf(ctx: Ctx, j: RepeatJob, run: RepeatRun): SessionView | null {
  if (run.sessionId) { const v = ctx.sessions.get(run.sessionId); if (v) return v; }
  const h = ctx.sessions.runningHelpers().find((x) => x.rec.repeat?.id === j.id && !!run.sessionId && (x.rec.pastIds ?? []).includes(run.sessionId));
  return h ? h.v : null;
}

/** Press Escape in an open run's pane, once it is checked to still be this job's helper. Returns whether it was pressed. */
export async function stopRun(ctx: Ctx, j: RepeatJob, run: RepeatRun): Promise<boolean> {
  const v = sessionOf(ctx, j, run);
  if (!v?.tmux || v.status === 'done') return false;
  const rec = ctx.sessions.starterOf(v.id);
  if (rec?.repeat?.id !== j.id || ctx.sessions.get(v.id)?.tmux !== v.tmux) return false;
  try { await ctx.tmux.sendKeys(v.tmux, ['Escape']); return true; } catch { return false; }
}

/** Three failed runs in a row pause the job, whatever ended them (a start that failed, a session that ended early, CodeWorks itself). */
function pauseOnStreak(x: RepeatJob): void {
  if (x.paused) return;
  const last = x.runs.slice(-FAILS_TO_PAUSE);
  if (last.length === FAILS_TO_PAUSE && last.every((y) => y.status === 'failed')) { x.paused = true; x.pausedWhy = `Paused after ${FAILS_TO_PAUSE} failed runs in a row. Look at the last reason, then resume it.`; }
}

export class Repeater {
  private busy = false;
  constructor(private ctx: Ctx, private now: Clock = Date.now) {}

  /** One look at every job. Never throws; one job's trouble never stops the others. */
  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const j of listJobs(this.ctx)) { try { await this.follow(j.id); } catch { /* looked at again at the next tick */ } }
      for (const j of listJobs(this.ctx)) {
        try { await this.due(j.id); } catch (e) {
          updateJob(this.ctx, j.id, (x) => { x.runs.push({ at: this.now(), status: 'failed', why: `CodeWorks could not run it: ${String((e as Error)?.message ?? e).slice(0, 200)}` }); pauseOnStreak(x); });
        }
      }
    } finally { this.busy = false; }
  }

  private fresh(id: string): RepeatJob | undefined { return listJobs(this.ctx).find((x) => x.id === id); }

  /** Follow the job's open run: note its report, stop it at its limit, finish it, or give up on it. */
  private async follow(id: string): Promise<void> {
    const j = this.fresh(id);
    const run = j && openRun(j);
    if (!j || !run) return;
    const now = this.now();
    const end = (status: RepeatRun['status'], why?: string, tokens = run.tokens ?? 0, endedAt = now) => {
      updateJob(this.ctx, id, (x) => {
        const r = openRun(x);
        if (!r) return;
        r.status = status; r.tokens = tokens; r.endedAt = endedAt;
        if (why) r.why = why;
        if (status === 'failed' && why?.startsWith('Still open')) { x.paused = true; x.pausedWhy = 'A run stayed open for hours, so the job paused itself (it may be waiting on a question). Resume it when that is dealt with.'; }
        else if (status === 'failed') pauseOnStreak(x);
      });
    };
    if (!run.sessionId) {
      // The start was under way when CodeWorks stopped: find the helper it made by its record, else give up after a while.
      const h = this.ctx.sessions.runningHelpers().find((x) => x.rec.repeat?.id === id && x.rec.born >= run.at - 60_000 && !j.runs.some((r) => r.sessionId === x.v.id));
      if (h) updateJob(this.ctx, id, (x) => { const r = openRun(x); if (r && !r.sessionId) { r.sessionId = h.v.id; r.tmux = h.v.tmux; } });
      else if (now - run.at > NO_SESSION_MS) end('failed', 'The session start was never recorded (CodeWorks stopped while it started).');
      return;
    }
    const v = sessionOf(this.ctx, j, run);
    if (v && v.id !== run.sessionId) updateJob(this.ctx, id, (x) => { const r = openRun(x); if (r) r.sessionId = v.id; });
    let tokens = run.tokens ?? 0;
    try { tokens = (await tokenUsage.forProject(j.project, v?.id ?? run.sessionId)).session?.total ?? tokens; } catch { /* the last count stays */ }
    const event = (status: string, why?: string) => {
      if (!v) return;
      try { this.ctx.sessions.ingest({ ts: now, session_id: v.id, project: v.project, agent: 'main', kind: 'cw_repeat_done', summary: `Repeating job "${j.name}": ${status}${why ? ` (${why})` : ''}`, payload: { job: j.id, name: j.name, status, tokens } }); } catch { /* the job's line is the record */ }
    };
    if (!v || v.status === 'done') {
      // A report nobody saw (the feature was off while the session reported and closed) is read from the closed session itself.
      const doneRec = v && !run.reportedAt ? this.ctx.sessions.starterOf(v.id) : undefined;
      const reported = run.reportedAt ?? (v && doneRec && reportedBack(v, doneRec) ? v.turnEndedAt ?? now : undefined);
      if (reported) {
        // A late-found report gets the same "done" event on the session's timeline as one seen live.
        if (!run.reportedAt) { updateJob(this.ctx, id, (x) => { const r = openRun(x); if (r) r.reportedAt = reported; }); event('done'); }
        end('done', undefined, tokens, reported);
      } else { end('failed', 'The session ended before it reported back.', tokens); event('failed', 'ended before it reported back'); }
      return;
    }
    if (tokens >= j.tokenCap) {
      await stopRun(this.ctx, j, run);
      end('stopped', `It reached its limit of ${words(j.tokenCap)} tokens (an estimate) and was stopped.`, tokens);
      event('stopped', 'token limit');
      return;
    }
    const rec = this.ctx.sessions.starterOf(v.id);
    if (!run.reportedAt && rec && reportedBack(v, rec)) {
      updateJob(this.ctx, id, (x) => { const r = openRun(x); if (r) { r.reportedAt = v.turnEndedAt ?? now; r.tokens = tokens; } });
      event('done');
      return;
    }
    if (run.reportedAt && now - run.reportedAt > FOLLOW_AFTER_REPORT_MS) { end('done', undefined, tokens, run.reportedAt); return; }
    if (!run.reportedAt && now - run.at > STUCK_MS) { end('failed', `Still open after ${Math.round(STUCK_MS / 3600_000)} hours with no report; it may be waiting on a question.`, tokens); return; }
    if (tokens !== run.tokens) updateJob(this.ctx, id, (x) => { const r = openRun(x); if (r) r.tokens = tokens; });
  }

  /** Run the job if it is due. The decision is made at once (no waiting), then written, then the session is started. */
  private async due(id: string): Promise<void> {
    const j = this.fresh(id);
    const now = this.now();
    if (!j || j.paused || j.nextAt === null || j.nextAt > now) return;
    const dueAt = j.nextAt;
    const others = listJobs(this.ctx).some((x) => x.id !== id && openRun(x));
    let skip: string | null = null;
    let pause: string | null = null;
    let real = j.project;
    if (now - dueAt > LATE_GRACE_MS) {
      // CodeWorks was up at that time (it started before it) when only this feature's switch was off.
      const why = dueAt >= this.ctx.health.startedAt ? 'Repeating jobs was switched off at that time' : 'CodeWorks was not running at that time';
      this.claim(id, dueAt, { at: dueAt, status: 'missed', why: `${why}, so this run was left out rather than run late.`, endedAt: now });
      return;
    }
    try {
      real = projectOf(this.ctx, j.project);
      if (real !== j.project) pause = 'The project folder is not the one approved.';
    } catch (e) { pause = (e as Error).message; }
    if (pause) { this.claim(id, dueAt, { at: dueAt, status: 'skipped', why: pause, endedAt: now }, `Paused: ${pause}`); return; }
    const l = limitsOf(this.ctx, j.account);
    const fuel = fuelHoldAccount(this.ctx, j.account);
    if (j.tag === SECURITY_WEEKLY_TAG && !featureOn('security-lane')) skip = 'The Security lane is off in Settings › Features, so the weekly security pass does not run (it could not record what it finds). It runs again once the lane is on; delete it here to remove it.';
    else if (openRun(j)) skip = 'Its last run is still open.';
    else if (others) skip = 'Another repeating job is running; only one runs at a time.';
    else if (fuel) skip = `Paused by the fuel stop. ${fuel.text}`;
    else if (typeof l?.fiveHour?.percent === 'number' && l.fiveHour.percent >= j.maxAccountPercent) skip = `The account's 5-hour window is at ${Math.round(l.fiveHour.percent)}%, at or above this job's level of ${j.maxAccountPercent}%.`;
    else if (typeof l?.week?.percent === 'number' && l.week.percent >= j.maxWeekPercent) skip = `The account's weekly window is at ${Math.round(l.week.percent)}%, at or above this job's level of ${j.maxWeekPercent}%.`;
    if (skip) { this.claim(id, dueAt, { at: dueAt, status: 'skipped', why: skip, endedAt: now }); return; }
    // The time is claimed, with a running run that has no session yet, before the session starts.
    if (!this.claim(id, dueAt, { at: dueAt, status: 'running' })) return;
    const startedAt = this.now();
    let started: { sessionId: string; tmux: string } | null = null;
    let why = '';
    try {
      started = await this.ctx.sessions.start({
        project: real, prompt: promptFor(j), model: j.model, permissionMode: j.mode, name: `repeat: ${j.name}`.slice(0, 60),
        snapshot: false, allowBypass: false, account: j.account, repeat: { id: j.id, name: j.name },
      });
    } catch (e) {
      why = String((e as Error)?.message ?? e).split('\n')[0].slice(0, 200);
      // A start that fails after its pane was made: keep the run and its limit by finding the helper by its record.
      const h = this.ctx.sessions.runningHelpers().find((x) => x.rec.repeat?.id === id && x.rec.born >= startedAt - 1000);
      if (h && h.v.tmux) started = { sessionId: h.v.id, tmux: h.v.tmux };
    }
    if (started) {
      const s = started;
      const saved = updateJob(this.ctx, id, (x) => { const r = x.runs.find((y) => y.status === 'running' && y.at === dueAt && !y.sessionId); if (r) { r.sessionId = s.sessionId; r.tmux = s.tmux; } });
      if (!saved) { try { await this.ctx.tmux.sendKeys(s.tmux, ['Escape']); } catch { /* the job was deleted meanwhile; its session is the owner's to end */ } }
      return;
    }
    updateJob(this.ctx, id, (x) => {
      const r = x.runs.find((y) => y.status === 'running' && y.at === dueAt && !y.sessionId);
      if (r) { r.status = 'failed'; r.why = `The session did not start: ${why}`; r.endedAt = this.now(); }
      pauseOnStreak(x);
    });
  }

  /**
   * Take a due time for good: move nextAt on and add `run`, in one write that re-reads the list. False when the job is gone, was
   * paused meanwhile or its time was already taken (then nothing is written and nothing may run).
   */
  private claim(id: string, dueAt: number, run: RepeatRun, pausedWhy?: string): boolean {
    let ok = false;
    updateJob(this.ctx, id, (x) => {
      if (x.paused || x.nextAt !== dueAt) return;
      ok = true;
      x.nextAt = nextDue(x.cron, this.now());
      x.runs.push(run);
      if (pausedWhy) { x.paused = true; x.pausedWhy = pausedWhy; }
    });
    return ok;
  }
}

/** The feature's background work: look at the jobs now and every 30 seconds. */
export function startRepeater(ctx: Ctx): () => void {
  const r = new Repeater(ctx);
  const first = setTimeout(() => void r.tick(), 15_000);
  const timer = setInterval(() => void r.tick(), TICK_MS);
  first.unref?.(); timer.unref?.();
  return () => { clearTimeout(first); clearInterval(timer); };
}
