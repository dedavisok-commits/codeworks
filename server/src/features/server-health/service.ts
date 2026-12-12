import type { Ctx } from '../../ctx.js';
import { HOUR, diskAlerts, newKills, reconcile, serviceAlerts, STOPPED_READINGS } from './rules.js';
import { Sampler, realMachine, type Machine } from './sample.js';
import { addSample, lastSamples, samplesSince, saveAlerts, seenRunning, storedAlerts } from './store.js';

/** One reading a minute. */
export const EVERY_MS = 60_000;

/**
 * Takes one reading, stores it and brings the alerts up to date (one pass of the service). Separate from the timer so a test
 * can run it with a machine of its own.
 */
export function pass(ctx: Ctx, sampler: Sampler): void {
  const before = lastSamples(ctx, 1)[0] ?? null;
  const s = sampler.take();
  if (!s) return;
  addSample(ctx, s);
  const existing = storedAlerts(ctx);
  const active = new Set(existing.map((a) => a.key));
  const day = samplesSince(ctx, s.at - 24 * HOUR, 1600);
  const found = [...diskAlerts(day, active), ...serviceAlerts(lastSamples(ctx, STOPPED_READINGS), seenRunning(ctx))];
  saveAlerts(ctx, reconcile(existing, found, newKills(before, s), s.at));
}

/** The background work: a reading every minute while the feature is on. Returns how to stop it. */
export function startSampling(ctx: Ctx, machine: Machine = realMachine): { stop(): void } {
  const sampler = new Sampler(machine);
  const run = () => { try { pass(ctx, sampler); } catch (e) { console.error('server-health: a reading failed:', (e as Error).message); } };
  const first = setTimeout(run, 5_000);
  const timer = setInterval(run, EVERY_MS);
  first.unref?.();
  timer.unref?.();
  return { stop: () => { clearTimeout(first); clearInterval(timer); } };
}
