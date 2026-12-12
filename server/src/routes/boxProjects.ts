import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { listBoxProjects } from '../services/remote/boxStart.js';

/**
 * New session on another box: the projects on a box, which are the folders directly
 * inside the project folders Settings › Other boxes lists for it. Asked of the box itself over its held SSH connection,
 * only when New session asks; a box that isn't prepared or can't be reached answers with why, in plain words. Login and
 * CSRF are enforced for every /api route by app.ts.
 */
export default async function boxProjectRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/api/boxes/:id/projects', async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const { box, ssh } = await ctx.sessions.readyBox(id);
      return { box: box.id, projects: await listBoxProjects(ssh, box) };
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      return reply.code(code && code >= 400 ? code : 502).send({ error: (e as Error).message });
    }
  });
}
