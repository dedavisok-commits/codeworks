import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { allCommands } from '../services/commands.js';
import { boxOfRequest } from '../services/remote/boxOfSession.js';
import { notOnBoxesMessage } from '../services/remote/sessionBox.js';
import os from 'node:os';

export default async function commandRoutes(app: FastifyInstance, ctx: Ctx) {
  /**
   * The slash commands for a session's folder. `session` (its id or tmux name) or a box project ('<box>:<name>') of a
   * session on another box: an empty list with a note, since this server's commands (its ~/.claude, its folder of the same
   * path) are not that box's.
   */
  app.get('/api/commands', async (req, reply) => {
    const { project, session } = req.query as { project?: string; session?: string };
    const box = boxOfRequest(ctx, { session, project });
    if (box) return { commands: [], note: notOnBoxesMessage(box) };
    let projectDir: string | undefined;
    if (project) {
      try { projectDir = ctx.sessions.resolveProjectDir(project); } catch (err) { return reply.code(400).send({ error: (err as Error).message }); }
    }
    return { commands: await allCommands({ projectDir, cwd: projectDir ?? os.homedir() }) };
  });
}
