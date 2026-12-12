import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../ctx.js';
import { personRefusal } from '../lib/personCheck.js';
import { restorePoints } from '../services/restorePoints.js';

/**
 * Restore points for project folders under ~ (services/restorePoints.ts): the Changes window's Restore points tab.
 * Signed in like every other /api route (writes need the CSRF token).
 *
 * Putting files back (POST /api/restore) and the switch (PUT /api/restore/enabled; off ends the owner's undo net) are the
 * owner's only, like the Rewind rail's Put back and Reset to starter: lib/personCheck.ts personRefusal (the login and its
 * CSRF token, Apache's device stamp on a connection Apache owns, or the Access pass on a clean server, and not a Claude
 * session's programs). "Can't tell" is a 403 and nothing changes. Taking a point and the reads stay open to the login.
 * Honest limit (as for the Done gate): a session that can use sudo, or run code as www-data, can get past it.
 */
export default async function restoreRoutes(app: FastifyInstance, ctx: Ctx) {
  const r = () => restorePoints(ctx);
  const q = (req: { query: unknown }) => (req.query ?? {}) as Record<string, unknown>;
  const b = (req: { body: unknown }) => (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  /** The refusal (403) for a change that isn't the owner's own, from their browser; true when it was refused. */
  const notPerson = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    const no = await personRefusal(ctx, req);
    if (no) { reply.code(403).send({ error: `Only you can do this, in the Restore points tab, from your browser. ${no}` }); return true; }
    return false;
  };

  /** The switch, why it can't be switched on (refused), and the points, newest first. */
  app.get('/api/restore', async (req) => r().list(q(req).folder));

  app.put('/api/restore/enabled', async (req, reply) => {
    if (await notPerson(req, reply)) return reply;
    const { folder, on } = b(req);
    if (typeof on !== 'boolean') return reply.code(400).send({ error: 'on must be true or false' });
    return r().setEnabled(folder, on);
  });

  /** "Take a point now". */
  app.post('/api/restore/point', async (req) => {
    const real = r().folderOf(b(req).folder);
    return r().take(real, { reason: 'manual', text: 'Taken by hand' });
  });

  app.get('/api/restore/changes', async (req) => ({ changes: await r().changes(q(req).folder, q(req).id) }));

  app.get('/api/restore/file', async (req) => r().file(q(req).folder, q(req).id, q(req).path));

  /** Put back one file, some, or everything (no paths); a "before-restore" point is taken first, so it can be undone. */
  app.post('/api/restore', async (req, reply) => {
    if (await notPerson(req, reply)) return reply;
    const { folder, id, paths } = b(req);
    return r().restore(folder, id, paths);
  });
}
