import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { restorePoints, type Point } from '../../services/restorePoints.js';
import { isUuid } from '../../services/transcripts.js';
import { fork } from './fork.js';
import { buildRail, isWorking, railFolder } from './rail.js';

/**
 * The Rewind rail's routes (behind the login like every /api route; the POST needs the CSRF token too).
 *
 * GET  /api/rewind?session                  the rail (rail.ts)
 * POST /api/rewind/restore                  { session, point, paths } put the files the owner confirmed back to a point
 * POST /api/rewind/fork                     { session, n, folder, withFiles } a new session from just before message n,
 *                                           in a new own copy (fork.ts); the owner's only, like restore
 *
 * Putting files back is the owner's action only, and goes through the Restore points' own restore()
 * (services/restorePoints.ts): the folder's refusal checks (locked folders, an always-on project,
 * project folders only, on its real path), a before-restore point first so it can be undone, exactly the files the
 * confirm list showed, no links followed, a file changed meanwhile left alone. On top of that, here: only the person
 * (lib/personCheck.ts personRefusal, the Done gate's check: the login and its CSRF token, the call came through Apache from
 * one of the person's devices, and not from a Claude session's programs); the folder the tab showed; each file as the
 * confirm list showed it; only this session's own copies (or the copy taken before a rewind, for Undo); and nobody working
 * in the folder, checked again in the folder's queue just before anything is written. A rewind that put files back
 * writes an event on the session's timeline.
 *
 * Honest limit (the same as the Done gate's): a session that can use sudo, or run code as www-data (for example a PHP page
 * in a site Apache serves from a folder it can write), can get past the person check.
 */

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
/** The most files one confirm list may carry. */
const MAX_PATHS = 5000;
const STATUSES = new Set(['changed', 'removed-since', 'added-since']);

export default async function rewindRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const sessionOf = (id: unknown) => {
    if (typeof id !== 'string' || !isUuid(id)) throw bad(400, 'session must be a session id');
    const v = ctx.sessions.get(id);
    if (!v) throw bad(404, "CodeWorks doesn't know that session");
    return v;
  };

  app.get('/api/rewind', async (req) => buildRail(ctx, sessionOf((req.query as { session?: unknown }).session)));

  app.post('/api/rewind/fork', async (req, reply: FastifyReply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can start a new session from here, from the Changes window's Rewind tab. ${no}` });
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const r = await fork(ctx, sessionOf(b.session), { n: b.n, folder: b.folder, withFiles: b.withFiles === true });
    ctx.bus.broadcast({ t: 'own-copies:changed', project: r.copy.project });
    return { copy: { name: r.copy.name, path: r.copy.path, branch: r.copy.branch }, tmux: r.tmux, sessionId: r.sessionId, brief: r.brief, files: r.files };
  });

  app.post('/api/rewind/restore', async (req, reply: FastifyReply) => {
    // Only the owner rewinds (see the note at the top of this file for what this check can and can't stop).
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can put files back, from the Changes window's Rewind tab. ${no}` });
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const v = sessionOf(b.session);
    if (v.host) throw bad(400, 'This session runs on another computer: CodeWorks keeps no copies of its files here.');
    const folder = railFolder(ctx, v);
    if (!folder) throw bad(400, "This session isn't in a project folder, so there are no copies of its files.");
    const real = restorePoints(ctx).folderOf(folder); // 403 with the reason for a folder that may never have points
    // The folder the tab showed: a session that moved since (a restart in another folder) is not put back blind.
    if (typeof b.folder !== 'string' || b.folder !== real) return reply.code(409).send({ error: 'This session\'s project folder is not the one the tab showed. Reload the Rewind tab and look again.' });
    if (typeof b.point !== 'string' || !/^\d{1,16}$/.test(b.point)) throw bad(400, 'point must be a restore point id');
    if (!Array.isArray(b.paths) || !b.paths.length || b.paths.length > MAX_PATHS) throw bad(400, 'paths must list the files the confirm list showed');
    for (const x of b.paths) {
      const o = x as { path?: unknown; status?: unknown } | null;
      if (!o || typeof o !== 'object' || typeof o.path !== 'string' || !STATUSES.has(String(o.status))) throw bad(400, 'Each file must say its path and its status as the confirm list showed it');
    }
    /** Nobody working in the folder, and the point is this session's own (or the copy taken before a rewind, for Undo). */
    const stillOk = (p?: Point): string | null => {
      const now = ctx.sessions.get(v.id) ?? v;
      if (isWorking(now)) return 'Claude is working in this session. Wait until it finishes its turn (or stop it), then put the files back: files put back under a working session can lose its work.';
      const busy = ctx.sessions.list().find((o) => o.id !== v.id && !o.host && isWorking(o) && railFolder(ctx, o) === real);
      if (busy) return `Another session (${busy.name || busy.id.slice(0, 8)}) is working in this project folder. Wait until it finishes, then put the files back.`;
      if (p && !(p.reason === 'before-restore' || (p.sessionId === v.id && (p.reason === 'prompt' || p.reason === 'step')))) return "That copy isn't one of this session's, so the Rewind tab can't put it back. Use the Restore points tab.";
      return null;
    };
    const early = stillOk();
    if (early) return reply.code(409).send({ error: early });
    // The same checks again in the folder's queue, just before anything is written.
    const r = await restorePoints(ctx).restore(real, b.point, b.paths, { stillOk });
    const n = r.restored.length;
    if (n) {
      const at = new Date(Number(b.point)).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      ctx.sessions.ingest({
        ts: Date.now(), session_id: v.id, project: v.project, agent: 'main', kind: 'cw_rewind_files',
        summary: `Rewind: put ${n} file${n === 1 ? '' : 's'} back from CodeWorks' copy of ${at}; the conversation didn't move`,
        payload: { folder: real, point: b.point, restored: n, undoId: r.undoId },
      });
    }
    return r;
  });
}
