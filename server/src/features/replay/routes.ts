import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { cleanRel, restorePoints } from '../../services/restorePoints.js';
import { restoreKeepMs } from '../../lib/retention.js';
import { findStep, shownStep } from '../../services/stepDetail.js';
import { boxOfSession } from '../../services/remote/boxOfSession.js';
import { notOnBoxesMessage } from '../../services/remote/sessionBox.js';
import { isUuid, transcriptFor } from '../../services/transcripts.js';
import { shownEdit, shownFile, shownPath } from './mask.js';
import { buildReplay, replayFolder, sessionCwd } from './replay.js';

/**
 * Session replay's routes (behind the login; read-only, and never cached).
 *
 * GET /api/replay?session                    the ticks (replay.ts)
 * GET /api/replay/step?session&tool          one step: what it did and what came back (stepDetail.ts shownStep, as the
 *                                            Conversation window shows it), and an edit's removed and added text (mask.ts)
 * GET /api/replay/file-list?session&point    the files that differ between the copy taken just before a message and now
 * GET /api/replay/file?session&point&path    one file as that copy kept it, masked (mask.ts shownFile)
 *
 * A step is found through the session's own log by its tool call's id, and a file through the Restore points' own reading
 * (the folder's refusals on its real path, paths inside the project, links never followed); nothing the browser names is read
 * as a path. Only this session's own copies (its messages' and ticked steps') are shown.
 */

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export default async function replayRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const sessionId = (v: unknown): string => {
    if (typeof v !== 'string' || !isUuid(v)) throw bad(400, 'session must be a session id');
    return v;
  };
  const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store');

  app.get('/api/replay', async (req, reply) => {
    const id = sessionId((req.query as { session?: unknown }).session);
    const r = await buildReplay(ctx, id);
    if (!r) throw bad(404, 'No replay for that session');
    noStore(reply);
    return r;
  });

  app.get('/api/replay/step', async (req, reply) => {
    const q = req.query as { session?: unknown; tool?: unknown };
    const id = sessionId(q.session);
    const tool = typeof q.tool === 'string' ? q.tool : '';
    if (!/^[\w-]{1,128}$/.test(tool)) throw bad(400, 'tool must be a step id');
    const transcript = transcriptFor(ctx, id);
    if (!transcript) throw bad(404, "This session's log is gone, so its steps can't be opened");
    const raw = await findStep(transcript, tool);
    if (!raw) throw bad(404, 'That step is not in the log');
    noStore(reply);
    const step = shownStep(raw);
    return { ...step, done: raw.done, edit: shownEdit(raw, step) };
  });

  /** This session's own copy (a prompt's or a ticked step's) in its project folder: the folder, or an error. */
  const ownPoint = async (id: string, point: unknown): Promise<{ folder: string; point: string }> => {
    if (typeof point !== 'string' || !/^\d{1,16}$/.test(point)) throw bad(400, 'point must be a restore point id');
    const onBox = boxOfSession(ctx, id);
    if (onBox) throw bad(409, notOnBoxesMessage(onBox));
    const folder = replayFolder(ctx, sessionCwd(ctx, id));
    if (!folder) throw bad(404, "This session isn't in a project folder, so there are no copies of its files");
    const real = restorePoints(ctx).folderOf(folder);
    // Only that point's own facts are read (no comparing every point with now).
    const p = await restorePoints(ctx).pointMeta(real, point);
    if (!p) throw bad(404, `That copy of the files is gone (copies are kept ${Math.round(restoreKeepMs() / 3600_000)} hours)`);
    if (p.sessionId !== id || (p.reason !== 'prompt' && p.reason !== 'step')) throw bad(403, "That copy isn't one of this session's");
    return { folder: real, point };
  };

  app.get('/api/replay/file-list', async (req, reply) => {
    const q = req.query as { session?: unknown; point?: unknown };
    const { folder, point } = await ownPoint(sessionId(q.session), q.point);
    const changes = await restorePoints(ctx).changes(folder, point);
    noStore(reply);
    // Paths are masked; one that masking changed is listed but can't be opened.
    return {
      changes: changes.map((c) => {
        const shown = shownPath(c.path);
        return { path: shown, status: c.status, open: shown === c.path };
      }),
    };
  });

  app.get('/api/replay/file', async (req, reply) => {
    const q = req.query as { session?: unknown; point?: unknown; path?: unknown };
    const { folder, point } = await ownPoint(sessionId(q.session), q.point);
    const rel = cleanRel(q.path);
    const f = await restorePoints(ctx).file(folder, point, rel);
    noStore(reply);
    return { ...shownFile(folder, rel, f), status: f.status };
  });
}
