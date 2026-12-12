import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from '../config.js';

/**
 * The full third-party notices (THIRD-PARTY-NOTICES.txt at the top of CodeWorks' folder, made by scripts/notices.ts):
 * every open-source part CodeWorks ships, with its copyright lines and licence texts. Served as plain text at
 * /third-party-notices.txt, outside /api/ and without a login, like the interface's own files: the licences ask for
 * the notices to go with the software, and a new server's Welcome page links to them before anyone has signed in.
 * Help's "Third-party notices" topic links here. Never anything but that one file.
 */
export const NOTICES_PATH = path.join(REPO_ROOT, 'THIRD-PARTY-NOTICES.txt');

/** The route, serving `file` (tests pass their own). */
export function noticeRoutesFor(file: string) {
  return async (app: FastifyInstance) => { app.get('/third-party-notices.txt', async (_req, reply) => {
    let text: string;
    try { text = await fs.promises.readFile(file, 'utf8'); } catch {
      return reply.code(404).type('text/plain; charset=utf-8').send('The third-party notices file is missing from this CodeWorks.\n');
    }
    return reply
      .type('text/plain; charset=utf-8')
      .header('Cache-Control', 'no-cache')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .send(text);
  }); };
}

const noticeRoutes: (app: FastifyInstance) => Promise<void> = noticeRoutesFor(NOTICES_PATH);
export default noticeRoutes;
