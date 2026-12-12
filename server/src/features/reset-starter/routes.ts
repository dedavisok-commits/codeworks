import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { restorePoints, RESET_ASIDE } from '../../services/restorePoints.js';
import { STARTER_FIXED, asideBytes, forgetAsideBytes, resetPolicy } from './policy.js';

/**
 * Reset to starter's routes (signed in like every /api route; writes need the CSRF token). What differs from the
 * starter is read through the ordinary GET /api/restore/changes and /api/restore/file with the starter's id; only
 * putting it back is here, because the ordinary POST /api/restore refuses the starter.
 *
 * Marking, removing and resetting to the starter are the owner's only, like the Rewind rail's Put back (lib/personCheck.ts
 * personRefusal: the login and its CSRF token, Apache's device stamp on a connection Apache owns, or the Access pass on a
 * clean server, and not a Claude session's programs). "Can't tell" is a 403 and nothing changes. Honest limit (as for the
 * Done gate): a session that can use sudo, or run code as www-data, can get past it.
 */
export async function resetStarterRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const r = () => restorePoints(ctx);
  /** The refusal (403) for a change that isn't the owner's own, from their browser; true when it was refused. */
  const notPerson = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    const no = await personRefusal(ctx, req);
    if (no) { reply.code(403).send({ error: `Only you can change the starter, from your browser. ${no}` }); return true; }
    return false;
  };
  const b = (req: { body: unknown }) => (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;

  /** The starter, whether resetting is allowed here, and how much the earlier resets' copies take. */
  app.get('/api/reset-starter', async (req) => {
    const info = await r().starterInfo(((req.query ?? {}) as Record<string, unknown>).folder);
    if (info.refused) return { ...info, allowed: false, asideBytes: 0 };
    const policy = resetPolicy(info.folder, ctx);
    return { ...info, allowed: policy.allowed, starterFixed: policy.starterFixed === true && !!info.starter, ...(policy.why ? { allowedWhy: policy.why } : {}), aside: RESET_ASIDE, asideBytes: asideBytes(info.folder, RESET_ASIDE) };
  });

  /** The assignment file's word: while it says no, the starter can't be marked, removed or reset to (403). */
  const refusal = (folder: unknown, o: { changesStarter?: boolean } = {}): string | null => {
    const p = resetPolicy(r().folderOf(folder), ctx);
    if (!p.allowed) return p.why ?? 'Resetting is turned off for this project.';
    return o.changesStarter && p.starterFixed ? STARTER_FIXED : null;
  };

  /** "Mark current files as the starter" (`replace: true` when one is there already: the window asks first). */
  app.post('/api/reset-starter/mark', async (req, reply) => {
    if (await notPerson(req, reply)) return reply;
    const { folder, replace } = b(req);
    const no = refusal(folder, { changesStarter: true });
    // A course project whose starter Get assignment could not mark (a full store, a starter over the size limit): with no
    // starter there, the one mark is let through, so Reset to starter is not dead for good. Once marked it is fixed.
    const missing = no === STARTER_FIXED && !(await r().starterInfo(folder)).starter;
    if (no && !missing) return reply.code(403).send({ error: no });
    return r().markStarter(folder, { replace: replace === true });
  });

  /** "Remove the starter": `id` is the starter the window showed. Its files go from the store within the hour. */
  app.post('/api/reset-starter/remove', async (req, reply) => {
    if (await notPerson(req, reply)) return reply;
    const { folder, id } = b(req);
    const no = refusal(folder, { changesStarter: true });
    if (no) return reply.code(403).send({ error: no });
    return r().removeStarter(folder, id);
  });

  /** "Reset to starter": the files the window listed (`paths`, each { path, status }), for the starter `id` it showed. */
  app.post('/api/reset-starter/reset', async (req, reply) => {
    if (await notPerson(req, reply)) return reply;
    const { folder, id, paths } = b(req);
    const real = r().folderOf(folder);
    const no = refusal(real);
    if (no) return reply.code(403).send({ error: no });
    if (!Array.isArray(paths)) return reply.code(400).send({ error: 'paths must be the list of files the window showed.' });
    try { return await r().resetToStarter(real, id, paths); } finally { forgetAsideBytes(real); }
  });
}
