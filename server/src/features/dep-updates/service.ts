import type { Ctx } from '../../ctx.js';
import { checkProject } from './check.js';
import { projectGate } from './gate.js';
import { loadState } from './store.js';

/**
 * The weekly look: CodeWorks' own timer, no cron entry and no systemd timer. Every 10 minutes it finds the watched
 * projects (the ones the person pressed Check now in) whose last check is over 7 days old and checks them, one after another.
 * A project that is no longer allowed (moved, locked) is skipped. Network use: package names to the public registries.
 */
export const WEEK_MS = 7 * 24 * 3600_000;
export const LOOK_EVERY_MS = 10 * 60_000;

export async function weeklyPass(ctx: Ctx, now = Date.now(), check: typeof checkProject = checkProject, isStopped: () => boolean = () => false): Promise<string[]> {
  const done: string[] = [];
  for (const [path, p] of Object.entries(loadState(ctx).projects)) {
    if (isStopped()) break; // the feature was switched off: the check under way finishes (it has its own deadline), no more start
    if (!p.watched || (p.checkedAt !== null && now - p.checkedAt < WEEK_MS)) continue;
    if (!loadState(ctx).projects[path]) continue; // deleted while an earlier one was checked
    try { const real = projectGate(ctx, path); await check(ctx, real, { now }); done.push(real); } catch { /* skipped; looked at again next time */ }
  }
  return done;
}

/** The pass under way for each CodeWorks, kept across a switch off and on so a new timer never starts a second one beside it. */
const passing = new WeakMap<Ctx, Promise<unknown>>();

export function startWeekly(ctx: Ctx, check: typeof checkProject = checkProject): () => void {
  let stopped = false;
  const look = () => {
    if (stopped || passing.has(ctx)) return;
    // A pass that fails is looked at again at the next tick; it never becomes an unhandled rejection.
    const p = weeklyPass(ctx, Date.now(), check, () => stopped).catch(() => []).finally(() => { if (passing.get(ctx) === p) passing.delete(ctx); });
    passing.set(ctx, p);
  };
  const first = setTimeout(look, 60_000);
  const timer = setInterval(look, LOOK_EVERY_MS);
  first.unref?.(); timer.unref?.();
  return () => { stopped = true; clearTimeout(first); clearInterval(timer); };
}
