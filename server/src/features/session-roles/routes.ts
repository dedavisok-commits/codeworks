import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { copyStarter, listRoles, starterView, ROLE_LIMITS } from './roles.js';
import { STARTERS } from './starters.js';

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/**
 * GET  /api/session-roles?project=<folder>   the roles for the New session dialog: the person's and, for a folder inside a
 *                                            project that a session may start in, the project's; the four starters; each role's
 *                                            problems. Reads files only; the folder goes through the same checks a start does
 *                                            (sessions.folderOf and startWhy: real path, project roots, locked folders).
 * POST /api/session-roles/copy { name }      saves a starter as ~/.claude/roles/<name>.md. Only the person (personRefusal): it
 *                                            writes into the person's own Claude folder. Never overwrites.
 */
export async function roleRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/api/session-roles', async (req) => {
    const q = (req.query as { project?: unknown } | undefined)?.project;
    let projectReal: string | null = null;
    let note: string | null = null;
    if (typeof q === 'string' && q) {
      let at;
      try { at = ctx.sessions.folderOf(q); } catch (e) { throw bad(400, (e as Error).message); }
      if (at.kind === 'project') {
        const why = ctx.sessions.startWhy(at);
        if (why) throw bad(400, why);
        projectReal = at.real;
      } else note = 'This folder is not inside a project, so only your own roles are listed.';
    }
    const starters = STARTERS.map(starterView);
    const mine = listRoles(projectReal);
    // A starter whose name your own role file already uses is hidden: the file is the one in use.
    const taken = new Set(mine.filter((r) => r.source === 'user' || r.shadows).map((r) => r.name));
    return { roles: mine, starters: starters.filter((s) => !taken.has(s.name)), copyable: STARTERS.map((s) => s.name), note, limits: ROLE_LIMITS };
  });

  app.post('/api/session-roles/copy', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can copy a starter role into your roles folder. ${no}` });
    const name = (req.body as { name?: unknown } | null)?.name;
    if (typeof name !== 'string') throw bad(400, 'name must be the name of a starter role');
    const file = copyStarter(name);
    return { ok: true, file };
  });
}
