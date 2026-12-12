import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { lastUsed } from '../services/lastUsed.js';

/**
 * Continue last (Home's ribbon and each project's row): the conversation the owner himself last typed in, overall or for one
 * project (`?project=<name>`), or null when there is none. The row has the shape of a past-sessions row (GET /api/history),
 * so the web app hands it to openOrContinue as it is. `?all=1` answers for every project and overall in one pass. See services/lastUsed.ts for how it is picked.
 */
export default async function lastUsedRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/api/sessions/last-used', async (req) => {
    const q = req.query as { project?: unknown; all?: unknown };
    // `?all=1`: Home's one request for every project row and the ribbon: { byProject: { <name>: row | null }, overall: row | null }.
    if (q.all === '1' || q.all === 'true') return lastUsed(ctx).resolveAll();
    const project = q.project;
    const row = await lastUsed(ctx).resolve(typeof project === 'string' && project ? project : undefined);
    return { session: row };
  });
}
