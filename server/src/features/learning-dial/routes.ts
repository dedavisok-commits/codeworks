import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { launchFolder } from '../../services/bridgeCaller.js';
import { journalProject } from '../work-journal/service.js';
import { resolveLevel } from './assignment.js';
import { LEVELS, LEVEL_LABELS, LEVEL_WORDS, cleanFiles, isLevel, writeSetting } from './levels.js';
import { logLevel } from './launch.js';
import { decide, projectOfSession } from './rule.js';

/**
 * The Learning dial's routes. Window routes (behind the login): read a project's level, read the level of a session's project,
 * and set it (the person's only, like the Done gate's approvals: a session could otherwise lower its own student's level).
 * Bridge route (POST /api/mod/learning-dial/check, the loader adds the hook-key and running-session checks): the bridge part
 * asks it before each tool call that changes files and gets allow or deny with the reason.
 *
 * GET /api/learning-dial/level?project         the project's level now, where it came from, the five levels in words
 * GET /api/learning-dial/session?session       the same for the project a session was started in (404 when it isn't in one)
 * PUT /api/learning-dial/level                 { project, level, files? } set it (refused with 409 while an assignment sets it)
 */
const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export default async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const projectOf = (v: unknown): string => {
    if (typeof v !== 'string' || !path.isAbsolute(v)) throw bad(400, 'project must be an absolute folder path');
    let real: string;
    try { real = fs.realpathSync(v); } catch { throw bad(400, 'That folder does not exist'); }
    const p = journalProject(ctx, real);
    if (!p || p !== real) throw bad(400, 'That folder is not a project folder the Learning dial can follow');
    return p;
  };
  const view = (project: string) => {
    const r = resolveLevel(ctx, project);
    return {
      project, name: path.basename(project), level: r.level, label: LEVEL_LABELS[r.level], words: LEVEL_WORDS[r.level], files: r.files,
      source: r.source, from: r.from ?? null, setAt: r.setAt ?? null,
      levels: LEVELS.map((id) => ({ id, label: LEVEL_LABELS[id], words: LEVEL_WORDS[id] })),
    };
  };
  const notPerson = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    const no = await personRefusal(ctx, req);
    if (no) { reply.code(403).send({ error: `Only you can change the Learning level, from your browser. ${no}` }); return true; }
    return false;
  };

  app.get('/api/learning-dial/level', async (req) => view(projectOf((req.query as { project?: unknown }).project)));

  app.get('/api/learning-dial/session', async (req, reply) => {
    const id = (req.query as { session?: unknown }).session;
    const at = typeof id === 'string' ? projectOfSession(ctx, id.slice(0, 64)) : null;
    if (!at) return reply.code(404).send({ error: "That session isn't in a project." });
    return view(at.project);
  });

  app.put('/api/learning-dial/level', async (req, reply) => {
    if (await notPerson(req, reply)) return reply;
    const b = (req.body ?? {}) as { project?: unknown; level?: unknown; files?: unknown };
    const project = projectOf(b.project);
    if (!isLevel(b.level)) throw bad(400, `level must be one of ${LEVELS.join(', ')}`);
    let files: string[];
    try { files = cleanFiles(b.files); } catch (e) { throw bad(400, (e as Error).message); }
    const now = resolveLevel(ctx, project);
    if (now.source === 'assignment') throw bad(409, `The level for this project is set by its assignment${now.from ? ` (${now.from})` : ''}, so it can't be changed here.`);
    writeSetting(ctx.db, project, b.level, files, Date.now());
    // The journal hears of the change through each running session of the project (a project with none logs it at its next start).
    for (const s of ctx.sessions.list()) {
      const dir = launchFolder(s) ?? s.cwd;
      if (s.host || !dir || journalProject(ctx, dir) !== project) continue;
      logLevel(ctx, { sessionId: s.id, cwd: dir, project }, b.level, 'project', now.level);
    }
    return view(project);
  });

  app.post('/api/mod/learning-dial/check', async (req) => {
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const tool = typeof b.tool === 'string' ? b.tool.slice(0, 60) : '';
    const input = { file_path: b.path, notebook_path: b.path, command: typeof b.command === 'string' ? b.command.slice(0, 8000) : undefined };
    const d = decide(ctx, String(b.sessionId ?? ''), tool, input);
    return { action: d.action, enforce: d.enforce, level: d.level, ...(d.why ? { why: d.why } : {}) };
  });
}
