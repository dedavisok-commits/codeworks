import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { FolderProbe, lockedSentence } from '../../lib/folderSafety.js';
import { checkToolchain, fixPrompt } from './check.js';

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/**
 * GET /api/toolchain/check?project=<folder>  the project's toolchain file against this server (check.ts).
 * Behind the login like every /api route. The folder is resolved the way every project route does (inside a project root, on
 * its real path) and must not be one a session may not start in (.git, login and key folders). It reads the file as text and
 * runs one fixed command (`mise --version`, sandboxed); what it answers is the parsed result, never a command's raw output.
 */
/** Checks running at once: each reads a project's files and may start one sandboxed run; more than this answers 429. */
export const MAX_CHECKS = 2;
let running = 0;

export async function toolchainRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/api/toolchain/check', async (req) => {
    const p = (req.query as { project?: unknown }).project;
    if (typeof p !== 'string' || !path.isAbsolute(p)) throw bad(400, 'project must be an absolute folder path');
    let real: string;
    try { real = ctx.sessions.resolveProjectDir(p); } catch (e) { throw bad(400, (e as Error).message); }
    const locked = new FolderProbe().lockedWhy(real);
    if (locked) throw bad(400, lockedSentence(locked));
    if (running >= MAX_CHECKS) throw bad(429, 'Other toolchain checks are running; try again in a moment.');
    running++;
    try {
      const c = await checkToolchain(real);
      return { ...c, fix: fixPrompt(c) };
    } finally { running--; }
  });
}
