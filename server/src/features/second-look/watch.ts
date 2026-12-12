import type { Ctx } from '../../ctx.js';
import { readRecord, recentIds, writeRecord } from './store.js';

/**
 * Keeps a review's record true while its reviewer runs: a restart or a move gives the pane a new tmux name, and /clear in the pane
 * gives the conversation a new session id (the same pane carrying on). Without this the report check, which compares the session id
 * and tmux name in the record, would refuse the reviewer's own report. Watches only reviews started in the last two days.
 */
const RECENT_MS = 2 * 86_400_000;
const EVERY_MS = 3000;
const active = new Set<string>();

/** Called by the start route once a reviewer runs. */
export function watch(id: string): void { active.add(id); }

export function startWatch(ctx: Ctx): () => void {
  for (const id of recentIds(RECENT_MS)) active.add(id);
  const tick = () => {
    for (const id of [...active]) {
      const rec = readRecord(id);
      if (!rec || Date.now() - rec.startedAt > RECENT_MS) { active.delete(id); continue; }
      const v = ctx.sessions.get(rec.reviewerSession);
      if (v?.tmux && v.tmux !== rec.tmux) { try { writeRecord({ ...rec, tmux: v.tmux }); } catch { /* the next tick tries again */ } }
    }
  };
  const onBroadcast = (m: unknown) => {
    const x = m as { t?: string; from?: string; to?: string; tmux?: string };
    if (x?.t !== 'rebind' || typeof x.from !== 'string' || typeof x.to !== 'string' || typeof x.tmux !== 'string') return;
    for (const id of active) {
      const rec = readRecord(id);
      if (rec && rec.reviewerSession === x.from) { try { writeRecord({ ...rec, reviewerSession: x.to, tmux: x.tmux }); } catch { /* the next tick finds it by the new id */ } }
    }
  };
  ctx.bus.on('broadcast', onBroadcast);
  const timer = setInterval(tick, EVERY_MS);
  return () => { clearInterval(timer); ctx.bus.off('broadcast', onBroadcast); active.clear(); };
}
