import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { indexerState } from './indexer.js';
import { parseInput, search } from './query.js';
import { keepDays, rowCount } from './store.js';

/**
 * Fleet search's routes (behind the login; never cached).
 *
 * GET /api/fleet-search?q&kind&project&session&days&showHidden   the steps whose masked text holds q (query.ts)
 * GET /api/fleet-search/status                                   how far the index has read the event record
 *
 * Both are the person's only (lib/personCheck.ts personRefusal: their browser, through Apache or the door, with the login's
 * CSRF token, and not from a Claude session's own programs): the results hold every project's commands, so a session never
 * reads them, the same rule as other cross-project reads. That refuses a cross-project read, never a project's own session's
 * work: nothing a session does needs this route.
 */
export default async function fleetSearchRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/api/fleet-search', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Fleet search is for you, in your browser. ${no}` });
    reply.header('Cache-Control', 'no-store');
    const input = parseInput((req.query ?? {}) as Record<string, unknown>);
    return { ...search(ctx, input), indexing: indexerState(ctx) };
  });

  app.get('/api/fleet-search/status', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Fleet search is for you, in your browser. ${no}` });
    reply.header('Cache-Control', 'no-store');
    return { indexing: indexerState(ctx), steps: rowCount(ctx.db), keepDays: keepDays() };
  });
}
