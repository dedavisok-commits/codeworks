import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import * as speech from '../services/speech.js';
import { sessionProject } from './v2.js';

export interface SpeechDeps {
  transcribe: (clip: string, prompt: string) => Promise<string>;
  speak: (text: string) => Promise<Buffer>;
  projectWords: (dir: string | null) => Promise<string>;
  clipPath: () => string;
  stop: () => void;
}

/**
 * The session's project folder (for the words Whisper should know), or null: never a folder session's folder or a project
 * root itself (a session started at ~/projects would otherwise pull words from every project under it).
 */
function projectDirOf(ctx: Ctx, sessionId: string): string | null {
  return sessionProject(ctx, sessionId ? ctx.sessions.get(sessionId) : undefined)?.path ?? null;
}

/** Dictation (mic button) and Read aloud: both run on this box. */
export function speechRoutes(deps: SpeechDeps) {
  return async function (app: FastifyInstance, ctx: Ctx) {
    app.addHook('onClose', async () => deps.stop());

    /** One recorded clip (multipart: optional `session` field first, then the audio) → its text. Nothing is sent to Claude. */
    app.post('/api/dictate', async (req, reply) => {
      const fields: Record<string, string> = {};
      let clip = '';
      try {
        for await (const part of req.parts({ limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 4, fieldSize: 200 } })) {
          if (part.type === 'field') { fields[part.fieldname] = String(part.value ?? ''); continue; }
          if (!/^(audio|video)\//.test(part.mimetype)) { part.file.resume(); return reply.code(415).send({ error: 'That is not a recording' }); }
          clip = deps.clipPath();
          await pipeline(part.file, fs.createWriteStream(clip, { flags: 'wx', mode: 0o600 }));
          if (part.file.truncated) return reply.code(413).send({ error: 'The recording is too long' });
        }
        if (!clip) return reply.code(400).send({ error: 'No recording' });
        const words = await deps.projectWords(projectDirOf(ctx, fields.session ?? '')).catch(() => '');
        const text = await deps.transcribe(clip, words);
        clip = ''; // transcribe() removes it
        return { text };
      } finally {
        if (clip) fs.rmSync(clip, { force: true });
      }
    });

    /** Text → spoken WAV (Piper). The browser sends long messages a piece at a time. */
    app.post('/api/speak', async (req, reply) => {
      const text = (req.body as { text?: unknown } | undefined)?.text;
      if (typeof text !== 'string' || !text.trim()) return reply.code(400).send({ error: 'Nothing to read' });
      if (text.length > speech.MAX_SPEAK_CHARS) return reply.code(413).send({ error: 'Too much text in one piece' });
      const wav = await deps.speak(text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' '));
      return reply.type('audio/wav').header('cache-control', 'no-store').send(wav);
    });
  };
}

export default speechRoutes({
  transcribe: speech.transcribe,
  speak: speech.speak,
  projectWords: speech.projectWords,
  clipPath: speech.clipPath,
  stop: speech.stopSpeech,
});
