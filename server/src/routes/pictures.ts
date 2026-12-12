import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../ctx.js';
import { uploadDirFor, uniqueDest } from './v2.js';
import { MAX_PICTURE_BYTES, PICTURE_TYPES, pictureIn, saveMarkup } from '../services/markup.js';

/**
 * Pictures on their way to Claude (the feature "Mark up pictures before they go to Claude"): the thumbnails under the
 * Conversation window's message box and the Mark up editor read a picture from the session's uploads folder here, and
 * Save sends the marked copy back. Only pictures directly in that session's uploads folder are ever read or removed.
 */
export default async function pictureRoutes(app: FastifyInstance, ctx: Ctx) {
  /** The session's uploads folder (its project's, or a folder session's own); 404 for an unknown session. */
  const uploadsOf = (session: unknown): string => {
    const view = typeof session === 'string' && session.length <= 80 ? ctx.sessions.get(session) : undefined;
    if (!view?.cwd) throw Object.assign(new Error('Unknown session'), { statusCode: 404 });
    return uploadDirFor(ctx, view);
  };

  /** One picture from the session's uploads folder, for a thumbnail or the editor. Never cached by the browser. */
  app.get('/api/pictures', async (req, reply) => {
    const q = req.query as { session?: unknown; path?: unknown };
    const file = pictureIn(uploadsOf(q.session), q.path);
    let fd: number;
    try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); } catch { return reply.code(404).send({ error: 'That picture is no longer there.' }); }
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > MAX_PICTURE_BYTES) { fs.closeSync(fd); return reply.code(st.isFile() ? 413 : 404).send({ error: st.isFile() ? 'That picture is larger than 50 MB.' : 'That picture is no longer there.' }); }
    reply.header('Content-Type', PICTURE_TYPES[path.extname(file).toLowerCase()]);
    // A picture whose original was blurred and removed must not live on in the browser's cache either.
    reply.header('Cache-Control', 'no-store');
    reply.header('Content-Length', st.size);
    return reply.send(fs.createReadStream('', { fd }));
  });

  /**
   * Save a marked copy (multipart: fields session, from, removeOriginal "1", then the PNG as `file`). The copy goes in
   * the same uploads folder; with removeOriginal (the editor always sends it after a blur) the picture it came from and
   * its earlier versions and the other copies marked from them are deleted. Returns the new path and what was removed.
   */
  app.post('/api/pictures/markup', async (req, reply) => {
    const fields: Record<string, string> = {};
    let png: Buffer | null = null;
    for await (const part of req.parts({ limits: { fileSize: MAX_PICTURE_BYTES + 1, files: 1, fields: 5, fieldSize: 8192 } })) {
      if (part.type === 'field') { fields[part.fieldname] = String(part.value ?? ''); continue; }
      try { png = await part.toBuffer(); } catch { png = null; }
      if (!png || part.file.truncated) return reply.code(413).send({ error: 'The marked picture is larger than 50 MB; nothing was saved.' });
    }
    if (!png) return reply.code(400).send({ error: 'No picture' });
    const uploads = uploadsOf(fields.session);
    const from = pictureIn(uploads, fields.from);
    return saveMarkup(ctx.kv, uploads, from, png, fields.removeOriginal === '1', uniqueDest);
  });
}
