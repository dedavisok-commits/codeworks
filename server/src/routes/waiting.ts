import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { waiting } from '../services/waiting.js';

/**
 * Home's Needs you list beyond the sessions stopped on a question (services/waiting.ts): unseen Ask AI answers,
 * checklist steps and PLAN.md items that wait on the owner, and errors that came back. The list only reads; Clear and
 * Bring back only hide and unhide rows (they tick, accept and mark nothing).
 */
export default async function waitingRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/api/waiting', async () => waiting(ctx).list());
  app.post('/api/waiting/clear', async (req) => {
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as { entries?: unknown };
    return { cleared: waiting(ctx).clear(b.entries) };
  });
  app.post('/api/waiting/restore', async () => ({ restored: waiting(ctx).restore() }));
}
