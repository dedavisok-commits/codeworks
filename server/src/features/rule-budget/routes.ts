import type { FastifyInstance } from 'fastify';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { lockedWhy, skippedWhy } from '../../lib/folderSafety.js';
import { scanRootsOf } from '../../services/projects.js';
import { projectFolderOf } from '../../services/sessions.js';
import { buildBudget } from './budget.js';

/**
 * `GET /api/rule-budget?project=<folder>`, behind the login. Read only: the gates are the Rules & memory routes' own
 * (resolveProjectDir) plus the project-folder, locked and skipped checks the other file-reading feature routes make, all on the
 * REAL path. It changes nothing and writes nothing.
 */
const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/api/rule-budget', async (req, reply) => {
    try {
      const p = (req.query as { project?: unknown }).project;
      if (typeof p !== 'string' || !path.isAbsolute(p)) throw bad(400, 'project must be an absolute folder path');
      let real: string;
      try { real = ctx.sessions.resolveProjectDir(p); } catch (e) { throw bad(400, (e as Error).message); }
      const folder = projectFolderOf(real, scanRootsOf(ctx.settings.get()));
      if (!folder) throw bad(400, "That folder isn't a project folder (it is a project root or isn't inside one).");
      const locked = lockedWhy(folder.path) ?? skippedWhy(folder.path);
      if (locked) throw bad(403, `CodeWorks doesn't read that folder: ${typeof locked === 'string' ? locked : 'it is locked'}.`);
      return buildBudget(folder.path);
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (!code) throw e;
      return reply.code(code).send({ error: (e as Error).message });
    }
  });
}
