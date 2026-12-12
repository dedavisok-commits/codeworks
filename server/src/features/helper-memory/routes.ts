import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { lockedWhy, skippedWhy } from '../../lib/folderSafety.js';
import { personRefusal } from '../../lib/personCheck.js';
import { scanRootsOf } from '../../services/projects.js';
import { boxOfRequest } from '../../services/remote/boxOfSession.js';
import { notOnBoxesMessage } from '../../services/remote/sessionBox.js';
import { projectFolderOf } from '../../services/sessions.js';
import { clearHelperMemory, listHelperMemory, readNotes, SCOPES, type Scope } from './service.js';

/**
 * Helper memory's routes, behind the login, all for one project folder given as `project`:
 *   GET  /api/helper-memory          the helper folders (names, reach, counts, sizes, whether MEMORY.md is longer than Claude loads)
 *   GET  /api/helper-memory/notes    one folder's notes, masked (a person's browser only: a Claude session's programs get 403)
 *   POST /api/helper-memory/clear    move one folder to the holding area (a person's browser only, and only with the listing's token)
 * The project must be a project folder, on its real path, not locked or skipped (the gates of the Rules routes and Work health).
 * A session on another box has its files there: 409. Nothing here sends a note to a session.
 */
const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const projectOf = (p: unknown): string => {
    const box = boxOfRequest(ctx, { project: p });
    if (box) throw bad(409, notOnBoxesMessage(box));
    if (typeof p !== 'string' || !path.isAbsolute(p)) throw bad(400, 'project must be an absolute folder path');
    let real: string;
    try { real = ctx.sessions.resolveProjectDir(p); } catch (e) { throw bad(400, (e as Error).message); }
    const folder = projectFolderOf(real, scanRootsOf(ctx.settings.get()));
    if (!folder) throw bad(400, "That folder isn't a project folder (it is a project root or isn't inside one).");
    const locked = lockedWhy(folder.path) ?? skippedWhy(folder.path);
    if (locked) throw bad(403, `CodeWorks doesn't read that folder: ${typeof locked === 'string' ? locked : 'it is locked'}.`);
    return folder.path;
  };
  const person = async (req: FastifyRequest, reply: FastifyReply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can do this, from your browser. ${no}` });
  };
  const fail = (e: unknown, reply: FastifyReply) => {
    const code = (e as { statusCode?: number }).statusCode;
    if (!code) throw e;
    return reply.code(code).send({ error: (e as Error).message });
  };
  const scopeOf = (s: unknown): Scope => { if (!SCOPES.includes(s as Scope)) throw bad(400, 'scope must be project, local, user or user2'); return s as Scope; };

  app.get('/api/helper-memory', async (req, reply) => {
    try { return await listHelperMemory(projectOf((req.query as { project?: unknown }).project)); } catch (e) { return fail(e, reply); }
  });
  app.get('/api/helper-memory/notes', { preHandler: person }, async (req, reply) => {
    try {
      const q = req.query as { project?: unknown; scope?: unknown; name?: unknown };
      const r = readNotes(projectOf(q.project), scopeOf(q.scope), String(q.name ?? ''));
      if ('error' in r) return reply.code(r.status).send({ error: r.error });
      return r;
    } catch (e) { return fail(e, reply); }
  });
  app.post('/api/helper-memory/clear', { preHandler: person }, async (req, reply) => {
    try {
      const b = (req.body ?? {}) as { project?: unknown; scope?: unknown; name?: unknown; token?: unknown };
      const r = await clearHelperMemory(projectOf(b.project), scopeOf(b.scope), String(b.name ?? ''), b.token);
      if ('error' in r) return reply.code(r.status).send({ error: r.error });
      return { held: r.held, from: r.from, restoreAs: r.restoreAs, root: r.root, ...(r.warning ? { warning: r.warning } : {}) };
    } catch (e) { return fail(e, reply); }
  });
}
