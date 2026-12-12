import type { Ctx } from '../../ctx.js';
import { addressProblem } from './address.js';
import { probe as realProbe, type Probe } from './probe.js';
import { MINUTE, freshFrom, isLate, stepSite, type Gap } from './rules.js';
import { jobs, lastAlive, log, saveCheck, setAlive, setLate, setWindowFrom, sites, type Site } from './store.js';

/** How often the watcher looks at what is due. A site is asked every `everyMin` minutes, never more often. */
export const TICK_MS = 20_000;
/** At most this many sites are asked at once. */
const BATCH = 4;

export interface Watcher {
  /** When this watcher started. */
  readonly startedAt: number;
  /** The stretch CodeWorks was off before it: a job whose call was due then gets a fresh window. */
  readonly gap: Gap;
  tick(now?: number): Promise<void>;
  stop(): void;
}

/** What a pass needs to know about this run of the watcher. */
export interface Run { startedAt: number; gap: Gap; stopped?: () => boolean }

/** One pass: ask the sites that are due, and mark the jobs that are late. `ask` is the check (a test hands in its own). A stopped run writes nothing. */
export async function pass(ctx: Ctx, run: Run, now: number, ask: (u: URL) => Promise<Probe> = (u) => realProbe(u)): Promise<void> {
  const stopped = () => run.stopped?.() === true;
  if (stopped()) return;
  const due = sites(ctx).filter((s) => s.lastCheck === null || now - s.lastCheck >= s.everyMin * MINUTE - 1000);
  const one = async (s: Site) => {
    // The address was checked when it was added; check again, since the rules can change.
    const a = addressProblem(s.url);
    const r: Probe = 'problem' in a ? { ok: false, status: null, ms: 0, error: a.problem } : await ask(a.url);
    if (stopped()) return; // the watcher stopped (the feature was turned off) while this check ran
    const next = stepSite({ state: s.state, fails: s.fails, since: s.since }, r.ok, now);
    saveCheck(ctx, s.id, next, r, now);
    const name = s.name || s.url;
    if (next.state !== s.state && !(s.state === 'unknown' && next.state === 'up')) log(ctx, next.state === 'down' ? 'site-down' : 'site-up', next.state === 'down' ? `${name} stopped answering${r.error ? ` (${r.error})` : ''}` : `${name} answers again`, now);
  };
  for (let i = 0; i < due.length; i += BATCH) await Promise.all(due.slice(i, i + BATCH).map((s) => one(s).catch(() => undefined)));
  if (stopped()) return;
  // Only a heartbeat clears a late mark (recordBeat); a restart never does.
  for (const j of jobs(ctx)) {
    if (j.late) continue;
    const times = { createdAt: j.created, lastBeat: j.lastBeat, periodMin: j.periodMin, graceMin: j.graceMin, windowFrom: j.windowFrom };
    // A fresh window from this restart is written down, so the next restart starts from it rather than from the old beat.
    const from = freshFrom(times, run.gap);
    if (from !== null && from > (j.windowFrom ?? 0)) setWindowFrom(ctx, j.id, from);
    if (isLate(times, run.gap, now)) {
      setLate(ctx, j.id, now);
      log(ctx, 'job-late', `${j.name} did not check in`, now);
    }
  }
  setAlive(ctx, now);
}

let current: Watcher | null = null;
/** The running watcher (the card shows when a job is due from its start). */
export const watcherNow = (): Watcher | null => current;

export function startWatching(ctx: Ctx, ask?: (u: URL) => Promise<Probe>): Watcher {
  const startedAt = Date.now();
  const gap: Gap = { from: lastAlive(ctx) ?? startedAt, to: startedAt };
  let running = false;
  let stopped = false;
  const run: Run = { startedAt, gap, stopped: () => stopped };
  const tick = async (now = Date.now()) => {
    if (running || stopped) return;
    running = true;
    try { await pass(ctx, run, now, ask); } catch (e) { console.error('watch-my-site: a pass failed:', (e as Error).message); } finally { running = false; }
  };
  setAlive(ctx, startedAt);
  const timer = setInterval(() => void tick(), TICK_MS);
  timer.unref?.();
  const first = setTimeout(() => void tick(), 3_000);
  first.unref?.();
  const w: Watcher = { startedAt, gap, tick, stop: () => { stopped = true; clearInterval(timer); clearTimeout(first); if (current === w) current = null; } };
  current = w;
  return w;
}
