import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { RETENTION_DEFAULTS, RETENTION_LIMITS, retention } from '../../lib/retention.js';
import { erasePreview, eraseProject, type EraseInput } from './erase.js';

/**
 * Data and retention's routes (behind the login; never cached). All are the person's only (lib/personCheck.ts personRefusal:
 * their own browser, not a Claude session's programs): they show what CodeWorks keeps about every project, and delete it.
 *
 * GET  /api/retention                         the periods now, their defaults and limits, and the oldest of each record kept
 * GET  /api/retention/erase-preview?project   Delete project's list of what goes (erase.ts), with a token for the delete
 * POST /api/retention/erase                   { project, token, confirm, folder?, folderConfirm? }: the delete itself
 *
 * The periods themselves are saved through the features' own settings route (PUT /api/features/retention/settings).
 */
export default async function retentionRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const person = async (req: Parameters<typeof personRefusal>[1]) => personRefusal(ctx, req);
  const oldest = (sql: string): number | null => (ctx.db.prepare(sql).get() as { t: number | null }).t ?? null;

  app.get('/api/retention', async (req, reply) => {
    const no = await person(req);
    if (no) return reply.code(403).send({ error: `Only you can see this, in your browser. ${no}` });
    reply.header('Cache-Control', 'no-store');
    return {
      now: retention(), defaults: RETENTION_DEFAULTS, limits: RETENTION_LIMITS,
      oldest: {
        events: oldest('SELECT MIN(ts) AS t FROM events'),
        errors: oldest("SELECT MIN(status_at) AS t FROM errors WHERE status != 'open'"),
        clipboard: oldest('SELECT MIN(ts) AS t FROM clipboard WHERE pinned = 0'),
      },
    };
  });

  app.get('/api/retention/erase-preview', async (req, reply) => {
    const no = await person(req);
    if (no) return reply.code(403).send({ error: `Only you can delete a project, from your own browser. ${no}` });
    reply.header('Cache-Control', 'no-store');
    return erasePreview(ctx, (req.query as { project?: unknown }).project);
  });

  app.post('/api/retention/erase', async (req, reply) => {
    const no = await person(req);
    if (no) return reply.code(403).send({ error: `Only you can delete a project, from your own browser. ${no}` });
    reply.header('Cache-Control', 'no-store');
    return eraseProject(ctx, (req.body ?? {}) as EraseInput);
  });
}
