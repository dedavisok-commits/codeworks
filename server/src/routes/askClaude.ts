import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../ctx.js';
import { guardIngest } from './hooks.js';
import { hearing } from '../services/hearing.js';
import { askClaude } from '../services/askClaude.js';
import { callingPaneOf } from '../services/callerProcess.js';

/**
 * Ask AI: the owner's question list per session. The Ask AI window adds questions and acts on the
 * answers; the codeworks-bridge mod asks what to put in front of Claude (after each step, with each prompt, while idle,
 * at the end of a turn) and records Claude's answers. services/askClaude.ts makes every decision and writes every text.
 */
export default async function askClaudeRoutes(app: FastifyInstance, ctx: Ctx) {
  const ask = askClaude(ctx);
  const bodyOf = (req: FastifyRequest) => (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const viewOf = (req: FastifyRequest) => {
    const v = ctx.sessions.get((req.params as { id: string }).id);
    if (!v) throw Object.assign(new Error('Unknown session'), { statusCode: 404 });
    return v;
  };
  const qidOf = (req: FastifyRequest) => (req.params as { qid: string }).qid;

  app.get('/api/sessions/:id/ask-claude', async (req) => ask.list(viewOf(req)));
  app.post('/api/sessions/:id/ask-claude', async (req) => {
    const v = viewOf(req);
    const question = ask.add(v, bodyOf(req).text);
    if (!(await callingPaneOf(ctx.sessions, req))) ctx.sessions.keepHelper(v.id, 'typed'); // his question makes a helper his (services/helperEnd.ts)
    return { question };
  });
  app.post('/api/sessions/:id/ask-claude/:qid/accept', async (req) => ({ question: ask.accept(viewOf(req), qidOf(req)) }));
  // The window showed these answers to the owner (Home's Needs you stops listing them). Never accepts anything.
  app.post('/api/sessions/:id/ask-claude/seen', async (req) => ({ marked: ask.seen(viewOf(req), bodyOf(req).ids) }));
  app.post('/api/sessions/:id/ask-claude/:qid/deeper', async (req) => ({ question: ask.deeper(viewOf(req), qidOf(req)) }));
  app.post('/api/sessions/:id/ask-claude/:qid/resubmit', async (req) => ({ question: ask.resubmit(viewOf(req), qidOf(req), bodyOf(req).text) }));

  // The bridge mod: hook token, from this box only. Every reply carries the event count, so the mod's band stays true.
  const sessionIdOf = (b: Record<string, unknown>) => (typeof b.sessionId === 'string' ? b.sessionId.slice(0, 64) : '');
  // The hook key; a refused call (missing or wrong key) is counted, and one let in is the session's bridge heard. The 15 s
  // idle check (at: idle) is heard too, but doesn't say Claude is working (services/hearing.ts flagOf).
  const allowed = (req: FastifyRequest) => {
    const b = bodyOf(req);
    const sid = sessionIdOf(b);
    if (!guardIngest(ctx, req, 'bridge', sid)) return false;
    hearing(ctx).noteHeard('bridge', sid, b.at !== 'idle');
    return true;
  };

  app.post('/api/mod/ask-claude/next', async (req, reply) => {
    if (!allowed(req)) return reply.code(401).send({ error: 'unauthorized' });
    const b = bodyOf(req);
    const at = b.at === 'tool' || b.at === 'prompt' || b.at === 'idle' ? b.at : null;
    if (!at) return reply.code(400).send({ error: 'at must be tool, prompt or idle' });
    const r = ask.next(sessionIdOf(b), at);
    return { events: ctx.events.count(), ...r };
  });

  app.post('/api/mod/ask-claude/stop', async (req, reply) => {
    if (!allowed(req)) return reply.code(401).send({ error: 'unauthorized' });
    const b = bodyOf(req);
    const background = Array.isArray(b.background)
      ? b.background.slice(0, 500).map((t) => { const o = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>; return { type: String(o.type ?? ''), status: String(o.status ?? '') }; })
      : undefined;
    const r = ask.stop(sessionIdOf(b), background);
    return { events: ctx.events.count(), ...r };
  });

  app.post('/api/mod/ask-claude/answer', async (req, reply) => {
    if (!allowed(req)) return reply.code(401).send({ error: 'unauthorized' });
    const b = bodyOf(req);
    const r = ask.answer(sessionIdOf(b), b.id, b.answer);
    return { events: ctx.events.count(), ok: true, text: r.text };
  });

  app.post('/api/mod/ask-claude/helper', async (req, reply) => {
    if (!allowed(req)) return reply.code(401).send({ error: 'unauthorized' });
    const b = bodyOf(req);
    const r = ask.helper(sessionIdOf(b), b.id);
    return { events: ctx.events.count(), ok: true, text: r.text };
  });
}
