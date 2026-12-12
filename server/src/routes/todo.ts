import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { withLegacyTodoFields } from '../lib/legacyOwnerFields.js';
import { planPlace, todoTracker, type StepBrief } from '../services/todo.js';

/**
 * The To-do & plan window: every step of the session's checklist with Claude's When/How/Who/ETA lines and
 * what CodeWorks saw of it (timings, helpers), and both meters with how their estimates were worked out. Also every
 * running session's current step in brief, for the status line.
 */
export default async function todoRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/api/sessions/:id/todo', async (req, reply) => {
    const { id } = req.params as { id: string };
    const v = ctx.sessions.get(id);
    if (!v) return reply.code(404).send({ error: 'Unknown session' });
    // The whole-plan meter is a project's: a folder session has its step checklist only.
    return withLegacyTodoFields(todoTracker(ctx).view(v, planPlace(v, (ctx.snapshot.projects ?? []) as Array<{ path: string; plan?: { file: string } }>)));
  });

  // Each running session's current step in brief, for the status line on its tab, Home, the title bar and Status &
  // helpers (one call for every session, asked every 10 s while one of them shows). Ended sessions are left out.
  app.get('/api/todo/steps', async () => {
    const t = todoTracker(ctx);
    const projects = (ctx.snapshot.projects ?? []) as Array<{ path: string; plan?: { file: string } }>;
    const now = Date.now();
    const steps: Record<string, StepBrief> = {};
    for (const v of ctx.sessions.list()) {
      if (v.status === 'done') continue;
      try { const b = t.brief(v, planPlace(v, projects).projectRoot, now); if (b) steps[v.id] = b; } catch { /* one bad list never hides the rest */ }
    }
    return { now, steps };
  });
}
