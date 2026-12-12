import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { projectGate } from '../../lib/featureProject.js';
import { compatReport } from './service.js';

/** `GET /api/rules-compat?project=<folder>`, behind the login; read only; the project goes through lib/featureProject.ts's gate. */
export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/api/rules-compat', async (req, reply) => {
    try { return compatReport(projectGate(ctx, (req.query as { project?: unknown }).project)); } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (!code) throw e;
      return reply.code(code).send({ error: (e as Error).message });
    }
  });
}
