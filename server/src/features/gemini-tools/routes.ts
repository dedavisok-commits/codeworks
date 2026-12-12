import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { redactThenCut } from '../../lib/redactCut.js';
import { waitingOnYou } from '../../services/waitingOnYou.js';
import { makeImage, watchVideo } from './tools.js';
import { DAILY_CAP } from './usage.js';

/**
 * Gemini tools routes: what the bridge's make_image and watch_video tools call (mods/codeworks-bridge/hooks/parts/geminiTools.ts).
 *
 * POST /api/mod/gemini-tools/image  { sessionId, prompt, aspect_ratio?, name? } → { ok, text, path, rel }
 * POST /api/mod/gemini-tools/video  { sessionId, source, question? }            → { ok, text }
 *
 * The loader checks the hook key and that the call names a session CodeWorks started that runs now on this server
 * The project is that session's own, as CodeWorks knows it, never what the call's
 * text says: pictures are saved only in it, and only its video files are read.
 */

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const bodyOf = (req: FastifyRequest) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;

export default async function geminiToolsRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  /** The calling session and its project. */
  const caller = (b: Record<string, unknown>) => {
    const sessionId = typeof b.sessionId === 'string' ? b.sessionId.slice(0, 64) : '';
    const v = ctx.sessions.get(sessionId);
    const p = waitingOnYou(ctx).projectOf(v);
    if (!v || !p) throw httpError(409, 'The Gemini tools work for sessions in a CodeWorks project; this session is not in one, so nothing was done.');
    return { v, project: p.path };
  };
  /** A line on the session's timeline. */
  const note = (v: { id: string; project?: string | null }, project: string, kind: string, summary: string) => {
    try { ctx.sessions.ingest({ ts: Date.now(), session_id: v.id, project: v.project || project, agent: 'main', kind, summary, payload: {} }); } catch { /* the timeline is a convenience */ }
  };

  app.post('/api/mod/gemini-tools/image', async (req) => {
    const b = bodyOf(req);
    const { v, project } = caller(b);
    const r = await makeImage(ctx.db, { project, prompt: b.prompt, aspect: b.aspect_ratio, name: b.name });
    note(v, project, 'gemini_image', `Gemini made a picture: ${r.rel}`);
    const kb = Math.max(1, Math.round(r.bytes / 1024));
    const text = [
      `Made with Gemini (${r.model}, through agy on the owner's Google subscription) and saved in the project at ${r.path} (${r.type.toUpperCase()}, ${kb.toLocaleString('en-US')} KB).`,
      'Open it with your Read tool to check it. If it is not right, call make_image again with a clearer description.',
      `Today this project has made ${r.used} of its ${DAILY_CAP.image} pictures.${r.tries > 1 ? ' (Google was busy the first time; the retry worked.)' : ''}`,
    ].join(' ');
    return { ok: true, text, path: r.path, rel: r.rel };
  });

  app.post('/api/mod/gemini-tools/video', async (req) => {
    const b = bodyOf(req);
    const { v, project } = caller(b);
    const r = await watchVideo(ctx.db, { project, source: b.source, question: b.question });
    // The source as given goes back masked (whole lines first), cut on a line only after that.
    const source = redactThenCut(r.source.replace(/\s+/g, ' '), 300, { mark: '…' }).text;
    note(v, project, 'gemini_video', `Gemini watched a video: ${source}`);
    const head = `Gemini (${r.model}, through agy on the owner's Google subscription) watched ${source}. Today this project has used ${r.used} of its ${DAILY_CAP.video} videos.`;
    const warn = r.opened ? '' : "\nNote: agy's run shows no sign that Gemini opened the video file, so this answer may not come from watching it. Check it against the video, or ask again.";
    const tail = '\nGemini gives text only. For a still picture of a moment it names, cut the frame out with ffmpeg and open it with your Read tool.';
    return { ok: true, text: `${head}${warn}\n\n${r.answer}\n${tail}` };
  });
}
