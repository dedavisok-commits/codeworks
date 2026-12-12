import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { buildMessage, parseNotes } from './message.js';

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/**
 * Line comments on the diff: build the one message the comments become, for the person to read before it goes anywhere.
 * This route only builds text: it reads no file and sends nothing. Sending is the window's next step, through CodeWorks'
 * existing ways (Up next's own route, POST /api/sessions/:id/up-next, or the Conversation window's message box), each with
 * its own gates. Only the person builds one (personRefusal: the login, its CSRF token, Apache's stamp, not a Claude
 * session), since the text is what they are shown and approve. The comments go only to a session working in the project they
 * were written on: the project folder passes the same gates as starting a session there (Sessions.folderOf, then startWhy:
 * projectStartDir's locks), and the session's own folder, by its real path, must be that folder or inside it.
 */
export default async function diffCommentRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.post('/api/diff-comments/message', async (req, reply) => {
    const refused = await personRefusal(ctx, req);
    if (refused) return reply.code(403).send({ error: `Only you can send line comments. ${refused}` });
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as { sessionId?: unknown; project?: unknown; notes?: unknown };
    if (typeof b.sessionId !== 'string' || !b.sessionId) throw bad(400, 'sessionId is required');
    if (typeof b.project !== 'string' || !path.isAbsolute(b.project)) throw bad(400, 'project must be an absolute folder path');
    const v = ctx.sessions.get(b.sessionId);
    if (!v) throw bad(404, 'Unknown session');
    if (v.host) throw bad(400, 'Line comments work only for sessions on this server.');
    const at = ctx.sessions.folderOf(b.project);
    if (at.kind !== 'project') throw bad(400, 'Line comments are for a project folder.');
    const why = ctx.sessions.startWhy(at);
    if (why) throw bad(403, why);
    let cwd: string;
    try { cwd = fs.realpathSync(typeof v.cwd === 'string' && path.isAbsolute(v.cwd) ? v.cwd : ''); } catch { throw bad(409, "This session's folder can't be found, so the comments can't be sent to it."); }
    if (cwd !== at.real && !cwd.startsWith(at.real + path.sep)) throw bad(409, "This session doesn't work in the project these comments are on. Send them from the Changes window of a session in that project.");
    return buildMessage(parseNotes(b.notes), at.real);
  });
}
