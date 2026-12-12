import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { projectGateFolder } from '../../lib/featureProject.js';
import { personRefusal } from '../../lib/personCheck.js';
import { isClean } from '../../profile/index.js';
import { memoryDirFor, readMemories, readRuleFile } from '../../services/newProject.js';
import { countLines } from '../rule-budget/budget.js';
import { collectSaid } from './collect.js';
import { buildSuggestions, lineTokenSets } from './service.js';

/**
 * Remember this's routes, behind the login and, because they read what the owner typed to sessions, the person check
 * (personRefusal: a Claude session's own programs get 403), for one `project` folder (lib/featureProject.ts's gate):
 *   GET  /api/remember-this?project=&min=   the proposed rules, each with its evidence and quotes
 *   POST /api/remember-this/dismiss         "Not a rule": remember a proposal's words so it does not come back
 *   POST /api/remember-this/reset           bring back everything dismissed for this project
 * Nothing here writes a CLAUDE.md or a memory file: the web buttons put a line in the editor or the memory form, and the person saves.
 * "Not a rule" is kept in CodeWorks' own database (never in the project, where a session could write a forged one).
 */
const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const KEY = 'feature:remember-this:dismissed';
const MAX_DISMISSED = 100;
/** The most lines of CLAUDE.md and memory compared with a proposal. */
const MAX_EXISTING = 5000;

export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const person = async (req: FastifyRequest, reply: FastifyReply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can do this, from your browser. ${no}` });
  };
  const fail = (e: unknown, reply: FastifyReply) => {
    const code = (e as { statusCode?: number }).statusCode;
    if (!code) throw e;
    return reply.code(code).send({ error: (e as Error).message });
  };
  const dismissed = (): Record<string, string[][]> => ctx.kv.get<Record<string, string[][]>>(KEY, {});

  app.get('/api/remember-this', { preHandler: person }, async (req, reply) => {
    try {
      const q = req.query as { project?: unknown; min?: unknown };
      const folder = projectGateFolder(ctx, q.project);
      const min = Math.max(2, Math.min(10, Number(q.min) || 2));
      const { said, sessions } = await collectSaid(ctx, folder);
      // What is already written down: the lines of this project's CLAUDE.md and of its memory notes.
      const existing: Array<Set<string>> = [];
      const md = readRuleFile(folder.path, 'CLAUDE.md');
      if (md.state === 'ok' && md.text) existing.push(...lineTokenSets(md.text));
      const room = () => Math.max(0, MAX_EXISTING - existing.length);
      const mem = readMemories(memoryDirFor(folder.path));
      for (const e of mem.entries.slice(0, 200)) { if (!room()) break; existing.push(...lineTokenSets(e.body.slice(0, 20_000), room())); }
      const stored = dismissed()[folder.path] ?? [];
      const built = buildSuggestions(said, { min, existing, dismissed: stored.map((t) => new Set(t)) });
      return {
        project: folder.path, ...built, min, scanned: { sessions, messages: said.length }, claudeMdLines: md.state === 'ok' && md.text ? countLines(md.text) : null, claudeMdState: md.state,
        note: isClean() ? '' : 'Only sessions on this server are counted; sessions on other boxes are not.',
      };
    } catch (e) { return fail(e, reply); }
  });

  app.post('/api/remember-this/dismiss', { preHandler: person }, async (req, reply) => {
    try {
      const b = (req.body ?? {}) as { project?: unknown; tokens?: unknown };
      const folder = projectGateFolder(ctx, b.project);
      if (!Array.isArray(b.tokens) || b.tokens.length < 1 || b.tokens.length > 12 || !b.tokens.every((t) => typeof t === 'string' && /^[a-z0-9']{1,30}$/.test(t))) throw bad(400, 'tokens must be a short list of words');
      const all = dismissed();
      const mine = all[folder.path] ?? [];
      all[folder.path] = [...mine, [...new Set(b.tokens as string[])].sort()].slice(-MAX_DISMISSED);
      ctx.kv.set(KEY, all);
      return { ok: true, remembered: all[folder.path].length };
    } catch (e) { return fail(e, reply); }
  });

  app.post('/api/remember-this/reset', { preHandler: person }, async (req, reply) => {
    try {
      const folder = projectGateFolder(ctx, ((req.body ?? {}) as { project?: unknown }).project);
      const all = dismissed();
      const n = (all[folder.path] ?? []).length;
      delete all[folder.path];
      ctx.kv.set(KEY, all);
      return { ok: true, brought: n };
    } catch (e) { return fail(e, reply); }
  });
}
