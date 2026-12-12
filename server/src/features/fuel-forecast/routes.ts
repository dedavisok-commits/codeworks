import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { forecastFor } from './service.js';

/**
 * The Fuel forecast's routes (behind the login). `GET /api/fuel-forecast`: each account's forecast (a range, or why there is
 * none), how it was worked out, and the sessions using the fuel. `POST /api/fuel-forecast/hold` `{ sessionId }`: hold the
 * session's waiting Up next jobs. Holding is the person's decision ("pause which?"), so like every change a session must not
 * make for itself it needs the person's own browser (lib/personCheck.ts): a Claude session's call is refused.
 */
export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/api/fuel-forecast', async () => forecastFor(ctx).status());

  app.post('/api/fuel-forecast/hold', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can hold a session's queue, in CodeWorks. ${no}` });
    const id = (req.body && typeof req.body === 'object' ? (req.body as { sessionId?: unknown }).sessionId : undefined);
    const v = typeof id === 'string' && id.length <= 64 ? ctx.sessions.get(id) : undefined;
    if (!v) return reply.code(404).send({ error: "That session isn't running here." });
    try { return { held: forecastFor(ctx).holdQueue(v) }; } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (!code) throw e;
      return reply.code(code).send({ error: (e as Error).message });
    }
  });
}
