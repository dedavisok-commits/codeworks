import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { lockedWhy, skippedWhy } from '../../lib/folderSafety.js';
import { personRefusal } from '../../lib/personCheck.js';
import { hasSandbox } from '../../lib/commandRunner.js';
import { waitingOnYou } from '../../services/waitingOnYou.js';
import { RULE_IDS } from './rules.js';
import { SCAN_KEY, opengrepInstalled, runs, scanning, startScan } from './runner.js';
import { codeCheckStore } from './store.js';

/**
 * Free-licence code check routes.
 *
 * GET  /api/code-check/status?project=   { installed, sandbox, rules, running, busyWith, last } (the signed-in window reads it)
 * POST /api/code-check/run               { project } → { started } at once; the scan runs on and its result shows in the status (person-only: it runs a program)
 *
 * The project is resolved the way the other per-project routes do (a project folder on its real path). The scan itself is lib/commandRunner.ts with bubblewrap required; findings go to the Error inbox as source
 * `security` (runner.ts). A press while a scan of the project is going joins it.
 */
const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const bodyOf = (req: FastifyRequest) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;

export default async function codeCheckRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const person = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    const no = await personRefusal(ctx, req);
    if (!no) return true;
    await reply.code(403).send({ error: `Only the owner can run the code check, from the Error inbox. ${no}` });
    return false;
  };

  /** The project the window names: a project folder, on its real path, not locked or skipped (as the Done gate does). */
  const projectOf = (dir: unknown) => {
    const project = waitingOnYou(ctx).resolveProject(dir);
    const why = lockedWhy(project.path) ?? skippedWhy(project.path);
    if (why) throw httpError(403, `CodeWorks doesn't scan this folder: ${why}.`);
    return project;
  };

  app.get('/api/code-check/status', async (req) => {
    const q = (req.query && typeof req.query === 'object' ? req.query : {}) as Record<string, unknown>;
    const project = projectOf(q.project);
    return {
      project: project.path, installed: opengrepInstalled(), sandbox: hasSandbox(), rules: RULE_IDS.length,
      running: !!runs.current(SCAN_KEY) && scanning?.path === project.path, busyWith: scanning && scanning.path !== project.path && runs.current(SCAN_KEY) ? scanning.name : null,
      last: codeCheckStore(ctx).get(project.path),
    };
  });

  /** Starts the scan and answers at once (a scan can take minutes, and the clean edition's door cuts a request at about 100 s); the window polls the status. */
  app.post('/api/code-check/run', async (req, reply) => {
    if (!(await person(req, reply))) return reply;
    const project = projectOf(bodyOf(req).project);
    const r = startScan(ctx, project.path, project.name);
    if ('busy' in r) throw httpError(409, `A scan of ${r.busy} is going. Wait for it to finish, then press again.`);
    return { started: true, joined: r.joined };
  });
}
