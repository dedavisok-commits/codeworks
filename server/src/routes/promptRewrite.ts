import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { promptRewriter, RewriteError, type RewriteDeps, defaultRewriteDeps } from '../services/promptRewrite.js';

/**
 * POST /api/sessions/:id/rewrite {text} → {text}: the Conversation window's Rewrite button (services/promptRewrite.ts). Behind
 * the login and CSRF token like every route. Only the text goes to Claude; nothing is typed into the session.
 */
export function promptRewriteRoutes(deps: RewriteDeps = defaultRewriteDeps) {
  return async function (app: FastifyInstance, ctx: Ctx) {
    const rw = promptRewriter(deps);
    app.post('/api/sessions/:id/rewrite', async (req, reply) => {
      const view = ctx.sessions.get((req.params as { id: string }).id);
      if (!view) return reply.code(404).send({ error: 'Unknown session' });
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      // The page that asked went away before the answer (a reload, a closed window): stop the run, so it frees the session at once.
      const ac = new AbortController();
      const gone = () => { if (!reply.raw.writableFinished) ac.abort(); };
      reply.raw.on('close', gone);
      try {
        return { text: await rw.rewrite(view, body.text, ac.signal) };
      } catch (e) {
        if (e instanceof RewriteError) return reply.code(e.status).send({ error: e.message });
        req.log.warn({ err: e }, 'prompt rewrite failed');
        return reply.code(500).send({ error: "Couldn't rewrite it: something went wrong in CodeWorks. Your text was left as it was." });
      } finally {
        reply.raw.off('close', gone);
      }
    });
  };
}

export default promptRewriteRoutes();
