import type { Ctx } from '../../ctx.js';
import { nextRun, parseSchedule } from '../../lib/schedule.js';
import type { FeatureHandle } from '../types.js';
import { backupNow, busyNow, clearLeftovers, stopRunning } from './backup.js';
import { resticDeps } from './restic.js';
import { readState, type BackupSettings } from './store.js';

/**
 * Backups' schedule: once a minute, while the feature is on and the place for the copies is set up and confirmed,
 * a backup starts when the schedule's next time after the last attempt has come (the shared lib/schedule.ts, so a clock
 * change never runs one twice or skips it). Nothing runs before the person confirmed the recovery password. A backup that
 * fails is tried again at the next scheduled time, not in a loop; a refusal (the folder for the copies moved onto a
 * project's drive, the bucket key gone) is kept as the last backup's outcome. At its start, and each minute while nothing runs, it clears leftovers.
 * Turning Backups off stops a backup or Restore drill already under way (restic stopped, nothing cleared after it).
 */
export function startBackups(ctx: Ctx, f: FeatureHandle<BackupSettings>, everyMs = 60_000): () => void {
  let stopped = false;
  // What a run stopped by a restart left in CodeWorks' own work folder (a staging copy, a drill, an export).
  try { clearLeftovers(); } catch { /* tried again at the next start */ }
  const tick = () => {
    if (stopped || busyNow()) return;
    // A drill or export cut off by a restart in its last 10 minutes was too young for the start's sweep: it goes now.
    try { clearLeftovers(); } catch { /* tried again next minute */ }
    if (!resticDeps.bin()) return;
    const s = f.settings();
    const st = readState(ctx);
    if (!s.repository || st.setUpFor !== s.repository || !st.confirmedAt) return;
    const sch = parseSchedule(s.schedule);
    if (!sch.ok) return;
    const due = nextRun(sch, new Date(st.lastAttempt ?? st.confirmedAt));
    if (!due || due.getTime() > Date.now()) return;
    void backupNow(ctx, s).catch((e: Error) => { console.error(`CodeWorks backups: the scheduled backup didn't run: ${e.message}`); });
  };
  const timer = setInterval(tick, everyMs);
  timer.unref?.();
  return () => { stopped = true; clearInterval(timer); stopRunning(); };
}
