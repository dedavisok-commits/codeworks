import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { handsOffOf, slugOf } from '../../services/tempSpace.js';
import { whereFor } from './service.js';

/**
 * Where the usage went, behind the login, read only. `GET /api/usage-where?session=<id>`: one session's ranked rows.
 * `GET /api/usage-where/all[?hidden=1]`: every session running here (desks and tests left out, hidden ones too unless hidden=1), biggest first, with its top rows. Nothing is
 * changed by either, so no person check is needed; the automatic desks are refused by name, as Temp space does.
 */
export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/api/usage-where', async (req, reply) => {
    const id = (req.query as { session?: unknown }).session;
    const v = typeof id === 'string' && id.length <= 64 ? ctx.sessions.get(id) : undefined;
    if (!v) return reply.code(404).send({ error: "That session isn't known." });
    const hands = handsOffOf(v, v.id, slugOf(v.cwd || ''), ctx.sessions);
    if (hands === 'desk') return reply.code(403).send({ error: 'That session is one of the automatic desks, which only their own project looks after.' });
    if (hands) return reply.code(403).send({ error: "That is one of CodeWorks' own test sessions, which are left out." });
    return whereFor(ctx).report(v);
  });
  app.get('/api/usage-where/all', async (req) => whereFor(ctx).all(Date.now(), (req.query as { hidden?: unknown }).hidden === '1'));
}
