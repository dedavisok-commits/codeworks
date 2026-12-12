import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { cleanRel } from '../../services/restorePoints.js';
import { journalProject } from '../work-journal/service.js';
import { eraseMoments } from '../work-journal/store.js';
import { blameCommit, blameLine, recentSaved } from './lookup.js';
import { KEEP_DAYS, OWNER } from './record.js';

/**
 * Session blame's routes (behind the login). Reading is the person's and any window's; forgetting is the person's only.
 *
 * GET    /api/session-blame/commit?project&hash          which session made this commit (lookup.ts)
 * GET    /api/session-blame/line?project&path&line       which session made the commit this line comes from
 * GET    /api/session-blame/recent?project               the project's saved commits, newest first
 * DELETE /api/session-blame?project                      forget this project's saved moments (the person only: personCheck)
 *
 * `project` is a project folder the work journal's gate accepts (journalProject: a real project folder inside the roots). No route writes a link: only the recorder does, from a session's own commit step.
 */

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export default async function blameRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const projectOf = (v: unknown): string => {
    if (typeof v !== 'string' || !path.isAbsolute(v)) throw bad(400, 'project must be an absolute folder path');
    let real: string;
    try { real = fs.realpathSync(v); } catch { throw bad(400, 'That folder does not exist'); }
    const p = journalProject(ctx, real);
    if (!p || p !== real) throw bad(400, 'That folder is not a project folder Session blame can answer for');
    return p;
  };

  app.get('/api/session-blame/commit', async (req) => {
    const q = req.query as { project?: unknown; hash?: unknown };
    return blameCommit(ctx, projectOf(q.project), typeof q.hash === 'string' ? q.hash.toLowerCase() : '');
  });

  app.get('/api/session-blame/line', async (req) => {
    const q = req.query as { project?: unknown; path?: unknown; line?: unknown };
    const project = projectOf(q.project);
    return blameLine(ctx, project, cleanRel(q.path), Number(q.line));
  });

  app.get('/api/session-blame/recent', async (req) => {
    const project = projectOf((req.query as { project?: unknown }).project);
    return { keepDays: KEEP_DAYS, commits: recentSaved(ctx, project) };
  });

  app.delete('/api/session-blame', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can forget the saved moments, from the Changes window. ${no}` });
    const project = projectOf((req.query as { project?: unknown }).project);
    return { forgotten: await eraseMoments(ctx.db, OWNER, { project }) };
  });
}
