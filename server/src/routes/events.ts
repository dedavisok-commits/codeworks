import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';

export default async function eventRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/api/events', async (req) => {
    const q = req.query as Record<string, string | undefined>;
    return {
      events: ctx.events.query({
        sinceId: q.since ? Number(q.since) : undefined,
        beforeId: q.before ? Number(q.before) : undefined,
        session: q.session || undefined,
        kind: q.kind || undefined,
        q: q.q || undefined,
        limit: q.limit ? Number(q.limit) : 300,
      }),
    };
  });

  /** Latest `claude agents --json --all` poll (refreshed every 5s by services/agents.ts). */
  app.get('/api/agents', async () => ({ agents: ctx.snapshot.agents ?? [] }));

  app.post('/api/notes', async (req, reply) => {
    const { text, session } = (req.body ?? {}) as { text?: string; session?: string };
    if (!text || typeof text !== 'string') return reply.code(400).send({ error: 'text is required' });
    const v = session ? ctx.sessions.get(session) : undefined;
    return ctx.sessions.ingest({ ts: Date.now(), session_id: v?.id ?? '', project: v?.project ?? '', agent: 'main', kind: 'note', summary: `Note: ${text.slice(0, 200)}`, payload: { text: text.slice(0, 10000) } });
  });
}
