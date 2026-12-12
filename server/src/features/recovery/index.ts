import type { ServerFeature } from '../types.js';
import { recoveryFor } from './batch.js';
import { routes } from './routes.js';

/**
 * Whole-box recovery. After a reboot or a crash that took several sessions at once, one card on Home lists every
 * session that was lost with its tmux session: what it was doing, how big its conversation is, what resuming would re-send,
 * and a note when another session already runs in its folder. The person ticks some or presses Resume all, is shown exactly
 * what will happen, and the sessions start one after another with a gap (Stop ends it). It only offers: nothing resumes by
 * itself after a boot, and always-on background sessions, sessions on other boxes and hidden ones are never listed (hidden only
 * when asked for). Folder: rows.ts (the list), batch.ts (the staggered start), routes.ts, tail.ts (a conversation's size).
 * The lost marker is SessionView.lost, set where a session is marked vanished (Sessions.reconcileOn). Web: web/src/features/recovery/.
 */
export const feature: ServerFeature = {
  id: 'recovery',
  title: 'Whole-box recovery',
  description: 'After a reboot or crash, lists the sessions that were lost with their cost, and resumes the ones you pick one after another.',
  group: 'serv',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 77,
  routes,
  /** Nothing runs while it is on; this is here so that turning it off ends a batch under way. */
  service(ctx) { return () => { recoveryFor(ctx).stop(); }; },
};
