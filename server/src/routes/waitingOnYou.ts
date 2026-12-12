import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../ctx.js';
import { guardIngest } from './hooks.js';
import { hearing } from '../services/hearing.js';
import { callerRefusal } from '../services/bridgeCaller.js';
import { waitingOnYou, type WonAction } from '../services/waitingOnYou.js';

/**
 * Waiting On You: per project, what a session needs the owner to do himself. The window lists it and sends Done, Explain
 * more, Ask, Handle it for me, Refuse and Check the list (the login and CSRF, as every window route); the codeworks-bridge mod adds, changes and lists tasks for
 * Claude (hook token, from this box only). services/waitingOnYou.ts makes every decision; what reaches Claude about
 * the owner's buttons goes through Ask Claude's /next and /stop (routes/askClaude.ts).
 */
export default async function waitingOnYouRoutes(app: FastifyInstance, ctx: Ctx) {
  const won = waitingOnYou(ctx);
  const bodyOf = (req: FastifyRequest) => (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;

  app.get('/api/waiting-on-you', async (req) => {
    const q = req.query as Record<string, unknown>;
    const list = won.list(q.project);
    return q.hashOnly === '1' ? { hash: list.hash } : list;
  });

  // Check the list: every open item to its own session (one request per session), from the window of session `session`.
  app.post('/api/waiting-on-you/check', async (req) => {
    const b = bodyOf(req);
    return won.check(b.project, { session: b.session });
  });

  const ACTIONS: readonly WonAction[] = ['done', 'reopen', 'explain', 'ask', 'handle', 'refuse'];
  app.post('/api/waiting-on-you/:tid/:action', async (req, reply) => {
    const { tid, action } = req.params as { tid: string; action: string };
    if (!ACTIONS.includes(action as WonAction)) return reply.code(404).send({ error: 'Unknown action' });
    const b = bodyOf(req);
    return won.act(b.project, tid, action as WonAction, { session: b.session, text: b.text });
  });

  // The bridge mod: as Ask Claude's routes, the hook key. Every session shares that key, so the session id a call names
  // is taken only when it is a session CodeWorks started that runs now on this box (services/bridgeCaller.ts; the service
  // refuses the rest with a text for Claude), and only then is that session's bridge heard.
  const sessionIdOf = (b: Record<string, unknown>) => (typeof b.sessionId === 'string' ? b.sessionId.slice(0, 64) : '');
  const allowed = (req: FastifyRequest) => {
    const sid = sessionIdOf(bodyOf(req));
    if (!guardIngest(ctx, req, 'bridge', sid)) return false;
    if (!callerRefusal(ctx.sessions.get(sid))) hearing(ctx).noteHeard('bridge', sid, true);
    return true;
  };

  app.post('/api/mod/waiting-on-you/add', async (req, reply) => {
    if (!allowed(req)) return reply.code(401).send({ error: 'unauthorized' });
    const b = bodyOf(req);
    const r = won.add(sessionIdOf(b), b);
    return { events: ctx.events.count(), ok: true, id: r.task.id, text: r.text };
  });

  app.post('/api/mod/waiting-on-you/update', async (req, reply) => {
    if (!allowed(req)) return reply.code(401).send({ error: 'unauthorized' });
    const b = bodyOf(req);
    return { events: ctx.events.count(), ok: true, text: won.update(sessionIdOf(b), b).text };
  });

  app.post('/api/mod/waiting-on-you/list', async (req, reply) => {
    if (!allowed(req)) return reply.code(401).send({ error: 'unauthorized' });
    return { events: ctx.events.count(), ok: true, text: won.listForClaude(sessionIdOf(bodyOf(req))).text };
  });
}
