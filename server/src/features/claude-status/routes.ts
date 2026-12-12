import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import type { FeatureHandle } from '../types.js';
import { answer } from './service.js';

/**
 * GET /api/claude-status[?session=<id>]  (behind the login) what Anthropic's public status page says, for the sessions that
 * failed or sit on an "API error, retrying" line (one session with ?session=). Answers { kind: 'none' } without reading
 * anything when there is no such failure, and { kind: 'account' } without reading the page when the error is about the
 * plan, billing or sign-in. It reads only; nothing is pausing, restarting or refusing a session.
 */
export async function routes(app: FastifyInstance, ctx: Ctx, _f: FeatureHandle): Promise<void> {
  app.get('/api/claude-status', async (req, reply) => {
    const q = req.query as { session?: unknown };
    if (q.session !== undefined && (typeof q.session !== 'string' || q.session.length > 80)) return reply.code(400).send({ error: 'session must be a session id' });
    return await answer(ctx, q.session || undefined);
  });
}
