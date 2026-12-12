import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { boardFor } from './service.js';

/** `GET /api/portfolio` (behind the login, read only): one row per project, from what CodeWorks already keeps. Nothing here changes anything. */
export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/api/portfolio', async () => boardFor(ctx).build());
}
