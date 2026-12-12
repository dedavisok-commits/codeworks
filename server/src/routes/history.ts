import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { boxOfTranscript, historyIndex, isUuid, transcriptFor } from '../services/transcripts.js';
import { notOnBoxesMessage } from '../services/remote/sessionBox.js';
import { boxOfSession } from '../services/remote/boxOfSession.js';
import { contentTypeOf, findSentFiles, readSentFile } from '../services/sentFiles.js';
import { boxName } from '../lib/owner.js';
import { findStep, shownStep } from '../services/stepDetail.js';
import { maskMessages } from '../lib/maskedSession.js';

export default async function historyRoutes(app: FastifyInstance, ctx: Ctx) {
  const index = historyIndex(ctx);

  app.get('/api/history', async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const limit = q.limit ? Math.floor(Number(q.limit)) : 100;
    const list = await index.list({
      project: q.project || undefined,
      q: q.q ? String(q.q).slice(0, 200) : undefined,
      limit: Number.isFinite(limit) && limit > 0 ? limit : 100,
      // tests=hide: Home leaves out CodeWorks' own test sessions unless "Show test sessions" is ticked.
      hideTests: q.tests === 'hide',
      // Rows of sessions and folders the owner hid are left out, unless showHidden=1 (they then carry hidden: true).
      isHidden: (id, cwd) => ctx.sessions.isHiddenRow(id, cwd, () => boxOfSession(ctx, id)),
      showHidden: q.showHidden === '1',
    });
    // A past helper says so on Home too, after its view has gone from the kept list (Sessions.helperMark).
    return { ...list, sessions: list.sessions.map((r) => { const helper = ctx.sessions.helperMark(r.id); return helper ? { ...r, helper } : r; }) };
  });

  app.get('/api/history/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isUuid(id)) return reply.code(400).send({ error: 'Invalid session id' });
    const notices = (req.query as { notices?: string }).notices === '1';
    const d = await index.detail(id, 2000, { notices });
    if (!d) return reply.code(404).send({ error: 'No transcript for that session' });
    // A helper's notice is tool output by another name: nothing of it goes out unmasked (services/stepDetail.ts).
    // The same goes for a step's label, which can carry a whole command, for whichever window asks. The messages' own
    // text is the Conversation window's to show (lib/maskedSession.ts masks it too for everything outside that window).
    d.messages = maskMessages(d.messages, false);
    return d;
  });

  // One of Claude's steps, opened from the Conversation window: what it did and what came back, with secrets taken out
  // (services/stepDetail.ts). Found through the log by the tool call's id; nothing the browser names is read as a path.
  app.get('/api/history/:id/step', async (req, reply) => {
    const { id } = req.params as { id: string };
    const tool = String((req.query as { tool?: string }).tool ?? '');
    if (!isUuid(id) || !/^[\w-]{1,128}$/.test(tool)) return reply.code(400).send({ error: 'Bad request' });
    const transcript = transcriptFor(ctx, id);
    if (!transcript) return reply.code(404).send({ error: 'No transcript for that session' });
    const raw = await findStep(transcript, tool);
    if (!raw) return reply.code(404).send({ error: 'That step is not in the log' });
    reply.header('Cache-Control', 'no-store');
    return { ...shownStep(raw), done: raw.done };
  });

  // A file Claude sent with SendUserFile (the Conversation window shows it): found through the transcript by the
  // tool call's id and the file's position in it, never by a path from the browser.
  app.get('/api/history/:id/sent-file', async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as { tool?: string; i?: string };
    const tool = String(q.tool ?? ''), index = Number(q.i);
    if (!isUuid(id) || !/^[\w-]{1,128}$/.test(tool) || !Number.isInteger(index) || index < 0 || index > 19) return reply.code(400).send({ error: 'Bad request' });
    // A box session's log names files on the box: the same path here is a this server file (or nothing), never what Claude
    // sent. Checked first, by the session and by any box's copy of its log (so a past box session is refused even when
    // this server also has a log under that id), and again by where its log was found.
    const onBox = boxOfSession(ctx, id);
    if (onBox) return reply.code(409).send({ error: notOnBoxesMessage(onBox) });
    const transcript = transcriptFor(ctx, id);
    if (!transcript) return reply.code(404).send({ error: 'No transcript for that session' });
    const box = boxOfTranscript(ctx, transcript);
    if (box) return reply.code(409).send({ error: notOnBoxesMessage(box) });
    const f = (await findSentFiles(transcript, tool))?.find((x) => x.index === index);
    if (!f) return reply.code(404).send({ error: 'Claude did not send that file' });
    const buf = readSentFile(id, f);
    if (!buf) return reply.code(410).send({ error: `${f.name} is no longer on ${boxName()}` });
    const ct = contentTypeOf(f.name);
    const ascii = f.name.replace(/[^\x20-\x7e]|["\\]/g, '_');
    reply.header('Content-Type', ct.type)
      .header('Content-Disposition', `${ct.inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name)}`)
      .header('Cache-Control', 'private, max-age=86400');
    if (ct.sandbox) reply.header('Content-Security-Policy', "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'");
    return reply.send(buf);
  });
}
