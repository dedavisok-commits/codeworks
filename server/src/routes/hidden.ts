import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { normFolder } from '../services/sessions.js';

/**
 * Hiding sessions and folders from CodeWorks' lists, tabs and alerts (Sessions.setHidden and friends). Only what is shown
 * changes: a hidden session keeps running and its Up next jobs still send. Signed in like every other /api route.
 */
export default async function hiddenRoutes(app: FastifyInstance, ctx: Ctx) {
  const state = () => ({ sessions: ctx.sessions.hiddenSessionIds(), folders: ctx.sessions.hiddenFolders() });

  app.get('/api/hidden', async () => state());

  app.put('/api/sessions/:id/hidden', async (req, reply) => {
    const { id } = req.params as { id: string };
    const hidden = (req.body as { hidden?: unknown } | null)?.hidden;
    if (!/^[\w:.-]{1,128}$/.test(id)) return reply.code(400).send({ error: 'Invalid session id' });
    if (typeof hidden !== 'boolean') return reply.code(400).send({ error: 'hidden must be true or false' });
    ctx.sessions.setHidden(id, hidden);
    return { ok: true, ...state() };
  });

  app.put('/api/hidden/folders', async (req, reply) => {
    const b = (req.body ?? {}) as { path?: unknown; below?: unknown; hidden?: unknown };
    if (typeof b.path !== 'string' || b.path.length > 1024 || b.path.includes('\0') || !b.path.startsWith('/') || !normFolder(b.path)) return reply.code(400).send({ error: 'path must be an absolute folder path' });
    if (typeof b.below !== 'boolean' || typeof b.hidden !== 'boolean') return reply.code(400).send({ error: 'below and hidden must be true or false' });
    ctx.sessions.setFolderHidden(b.path, b.below, b.hidden);
    return { ok: true, ...state() };
  });

  app.post('/api/hidden/clear', async () => {
    ctx.sessions.clearHidden();
    return { ok: true, ...state() };
  });
}
