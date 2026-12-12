import type { FastifyInstance } from 'fastify';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { ownCopyProjectFolder } from '../../lib/featureProject.js';
import { lockedWhy, skippedWhy } from '../../lib/folderSafety.js';
import { launchFolder } from '../../services/bridgeCaller.js';
import { scanRootsOf } from '../../services/projects.js';
import { boxOfView } from '../../services/remote/sessionBox.js';
import { projectFolderOf } from '../../services/sessions.js';
import { MEASURES, buildReport, itemsOf, type Measure } from './report.js';

/**
 * Work health's routes, behind the login: `GET /api/work-health` (the weeks of a project, by `project` or by the
 * `session` that is asking, since the To-do & plan window knows its session and not its folder) and `GET /api/work-health/items`
 * (what was counted for one reading in one week). Read only. Like the routes that read a project's folder, the project must be a
 * project folder (not a root, not a folder inside none), on its real path, and not one the folder picker locks or skips.
 */

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const projectOf = (q: { project?: unknown; session?: unknown }): string => {
    let dir: string;
    if (typeof q.session === 'string') {
      const v = ctx.sessions.get(q.session);
      if (!v) throw bad(404, "That session isn't known.");
      if (boxOfView(v)) throw bad(409, 'A session on another box has its files there, so its project is not read here.');
      const launch = launchFolder(v);
      if (!launch) throw bad(404, "That session isn't in a project.");
      dir = launch;
    } else if (typeof q.project === 'string' && path.isAbsolute(q.project)) dir = q.project;
    else throw bad(400, 'Give a project (an absolute folder path) or a session.');
    let real: string;
    try { real = ctx.sessions.resolveProjectDir(dir); } catch (e) { throw bad(typeof q.session === 'string' ? 404 : 400, typeof q.session === 'string' ? "That session isn't in a project." : (e as Error).message); }
    // A session working in an own copy of a project (outside every project) reads its project.
    const folder = projectFolderOf(real, scanRootsOf(ctx.settings.get())) ?? (typeof q.session === 'string' ? ownCopyProjectFolder(ctx, real) : null);
    if (!folder && typeof q.session === 'string') throw bad(404, "That session isn't in a project.");
    if (!folder) throw bad(400, "That folder isn't a project folder (it is a project root or isn't inside one).");
    const locked = lockedWhy(folder.path) ?? skippedWhy(folder.path);
    if (locked) throw bad(403, `CodeWorks doesn't read that folder: ${typeof locked === 'string' ? locked : 'it is locked'}.`);
    return folder.path;
  };
  const fail = (e: unknown, reply: { code(n: number): { send(b: unknown): unknown } }) => {
    const code = (e as { statusCode?: number }).statusCode;
    if (!code) throw e;
    return reply.code(code).send({ error: (e as Error).message });
  };

  app.get('/api/work-health', async (req, reply) => {
    try { return await buildReport(ctx, projectOf(req.query as Record<string, unknown>)); } catch (e) { return fail(e, reply); }
  });

  app.get('/api/work-health/items', async (req, reply) => {
    try {
      const q = req.query as Record<string, unknown>;
      const project = projectOf(q);
      if (typeof q.measure !== 'string' || !(MEASURES as readonly string[]).includes(q.measure)) throw bad(400, `measure must be one of ${MEASURES.join(', ')}.`);
      if (typeof q.week !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(q.week)) throw bad(400, 'week must be the date of a Monday, like 2026-10-26.');
      const listed = await itemsOf(ctx, project, q.measure as Measure, q.week);
      if (!listed) throw bad(400, "That isn't one of the weeks kept.");
      return listed;
    } catch (e) { return fail(e, reply); }
  });
}
