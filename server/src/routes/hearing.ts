import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { hearing } from '../services/hearing.js';

/**
 * "Can CodeWorks hear Claude?" (services/hearing.ts): the state the title bar's alert and Settings › Claude Code hooks
 * show, and one session's heard times for its Status & helpers window. Read-only. Signed in like every other /api route.
 */
export default async function hearingRoutes(app: FastifyInstance, ctx: Ctx) {
  // ?recheck=1 reads Claude Code's settings and the key file again first (still read-only).
  app.get('/api/hearing', async (req) => {
    const q = (req.query ?? {}) as Record<string, unknown>;
    return q.recheck === '1' ? hearing(ctx).check() : hearing(ctx).current();
  });
  app.get('/api/hearing/sessions/:id', async (req) => {
    const id = String((req.params as { id?: string }).id ?? '').slice(0, 64);
    return hearing(ctx).session(id);
  });
}
