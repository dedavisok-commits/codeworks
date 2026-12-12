import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { projectOrCopyGate } from '../../lib/featureProject.js';
import { copyLine, readLaunchFile, showCommand } from './launchConfig.js';

/**
 * `GET /api/preview-launch?project=<folder>`, behind the login, read only: the entries of `.claude/launch.json` with the
 * exact command (and argv, one item per argument), folder, port and env NAMES (never values), or why a file or entry can't be used. The project goes through
 * lib/featureProject.ts's gate; a session in an own copy reads the copy's own file. It starts nothing, writes nothing and sends nothing to any port.
 */
export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/api/preview-launch', async (req, reply) => {
    try {
      const project = projectOrCopyGate(ctx, (req.query as { project?: unknown }).project);
      const file = readLaunchFile(project);
      return {
        project, state: file.state, why: file.why ?? null, version: file.version, more: file.more,
        entries: file.entries.map((e) => ({
          // argv: the program and each argument as its own item, so the window shows one per line, exactly as they are run.
          name: e.name, argv: e.exec ? [e.exec, ...e.args] : [], command: e.exec ? showCommand(e.exec, e.args) : '', copy: e.exec ? copyLine(e.cwd, e.exec, e.args) : '', cwd: e.cwdRel, port: e.port, url: e.url, autoPort: e.autoPort,
          envNames: e.envNames, ignored: e.ignored, problem: e.problem ?? null,
        })),
      };
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (!code) throw e;
      return reply.code(code).send({ error: (e as Error).message });
    }
  });
}
