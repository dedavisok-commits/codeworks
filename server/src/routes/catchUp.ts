import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { MAX_AGO_MS, countsOf, type CatchCounts } from '../lib/catchUp.js';
import { catchUpOf, catchUpRead } from '../services/catchUp.js';
import type { SessionView } from '../lib/state.js';

/**
 * The catch-up card (lib/catchUp.ts, services/catchUp.ts): what a session did while the owner was away. Each device keeps
 * when it last looked at each session's tab on its own clock, so it sends how long ago that was ("ago") and how long ago
 * it came back ("upto", 0 for now), and the server turns those into moments on its own clock: a device whose clock is a
 * little off still gets the right window. Read only; signed in like every other /api route.
 */

/** Sessions in one Home request. */
export const MAX_IDS = 50;

const ID = /^[\w:.-]{1,100}$/;

/**
 * A length of time in ms from a query value, or null when it isn't a whole number. Longer than 30 days reads as 30 days:
 * events are kept 30 days, so nothing older could be told anyway, and a device that last looked at a session longer
 * ago than that (the tablet left in a drawer) still gets its line.
 */
function span(v: unknown): number | null {
  if (typeof v !== 'string' || !/^\d{1,13}$/.test(v)) return null;
  return Math.min(Number(v), MAX_AGO_MS);
}

export default async function catchUpRoutes(app: FastifyInstance, ctx: Ctx) {
  // The card at the top of a session's Conversation window: everything, each list capped.
  app.get('/api/sessions/:id/catchup', async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as { ago?: unknown; upto?: unknown };
    const v = ctx.sessions.get(id);
    if (!v) return reply.code(404).send({ error: 'Unknown session' });
    const ago = span(q.ago);
    const upto = q.upto === undefined ? 0 : span(q.upto);
    if (ago === null || upto === null || upto > ago) return reply.code(400).send({ error: 'ago and upto must be lengths of time in ms, upto no more than ago' });
    const now = Date.now();
    return { now, catchUp: catchUpOf(ctx, v, now - ago, now - upto, now) };
  });

  // Home's one line per session: the counts for each session asked, from when this device last looked at its tab to now.
  // Asked every minute: the rows read are kept, so each ask reads only the events stored since the last (keptRowsOf).
  // ids=<id>,<id>&ago=<ms>,<ms>, the same order. A session CodeWorks doesn't know, or whose ago isn't a length of time,
  // is left out; so is one this request had no time left for (catchUpRead), which is named in `later` and comes on the
  // next ask.
  app.get('/api/catchup', async (req, reply) => {
    const q = req.query as { ids?: unknown; ago?: unknown };
    const ids = typeof q.ids === 'string' && q.ids ? q.ids.split(',') : [];
    const agos = typeof q.ago === 'string' && q.ago ? q.ago.split(',') : [];
    if (ids.length > MAX_IDS || ids.length !== agos.length || ids.some((x) => !ID.test(x))) {
      return reply.code(400).send({ error: `ids and ago must be lists of the same length (up to ${MAX_IDS}): session ids, and lengths of time in ms` });
    }
    const now = Date.now();
    const asks: Array<{ v: SessionView; since: number }> = [];
    for (let i = 0; i < ids.length; i++) {
      const ago = span(agos[i]);
      const v = ctx.sessions.get(ids[i]);
      if (ago !== null && v && !asks.some((a) => a.v.id === v.id)) asks.push({ v, since: now - ago });
    }
    const { cards, later } = await catchUpRead(ctx, asks, now);
    const items: Record<string, CatchCounts & { since: number }> = {};
    for (const { v, since } of asks) { const c = cards.get(v.id); if (c) items[v.id] = { since, ...countsOf(c) }; }
    return { now, items, later };
  });
}
