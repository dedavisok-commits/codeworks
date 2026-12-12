import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { stuck } from '../services/stuck.js';

/**
 * "May be stuck" (services/stuck.ts): the signs the title bar's alert and the worksheet tabs show, and Not stuck, which
 * hides a session's current signs on every device until another one shows. Nothing here acts on a session: Open and
 * Stop Claude in the alert use the routes every window uses. Signed in like every other /api route.
 */
export default async function stuckRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/api/stuck', async () => stuck(ctx).state);
  app.post('/api/stuck/dismiss', async (req, reply) => {
    const id = (req.body as { id?: unknown } | null)?.id;
    if (typeof id !== 'string' || !id || id.length > 64) return reply.code(400).send({ error: 'id must be a session id' });
    return { ok: true, hidden: stuck(ctx).dismiss(id) };
  });
}
