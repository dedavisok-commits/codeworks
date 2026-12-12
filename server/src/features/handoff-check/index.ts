import type { Ctx } from '../../ctx.js';
import type { ServerFeature } from '../types.js';
import { HANDOFF_WATCH_MS } from '../../routes/handoffs.js';
import { checkOf } from './hold.js';
import { routes } from './routes.js';

/**
 * Cold-start check for handoffs. Before "Continue here, fresh" clears a session, CodeWorks reads the handoff file (plain
 * code, no tokens, nothing run) for a goal, a state, next steps, and the files and commands it names. A missing goal or next steps
 * holds the clear and the Conversation window says so, with Ask Claude to fix it and Clear anyway; a missing named file only warns.
 * Passing means the file has the right parts, not that what it says is true. Folder: check.ts (the checker), hold.ts (when it runs
 * and what holds), routes.ts. The hold is asked by services/handoffFresh.ts due(); the findings live on the handoff record
 * (SessionHandoff.check). Web: web/src/features/handoff-check/.
 */
export const feature: ServerFeature = {
  id: 'handoff-check',
  title: 'Handoff check',
  description: 'Checks a handoff file for a goal, next steps and real files before the session is cleared, and holds the clear if something is missing.',
  group: 'sess',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 34,
  routes,
  /** Looks at each written handoff every few seconds, so the banner shows the findings in both modes (a fresh clear also asks on its own). */
  service(ctx: Ctx) {
    const h = setInterval(() => {
      try { for (const v of ctx.sessions.list()) { const h = v.handoff; if (h?.writtenAt && !h.next && h.fresh?.state !== 'done' && h.fresh?.state !== 'failed' && Date.now() - h.askedAt <= HANDOFF_WATCH_MS) checkOf(ctx, v); } } catch { /* the next look */ }
    }, 3000);
    h.unref();
    return () => clearInterval(h);
  },
};
