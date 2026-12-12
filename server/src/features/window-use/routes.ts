import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import type { FeatureHandle } from '../types.js';
import { all, count, isHow, isKind, reset } from './store.js';

/** The most counts taken in a minute, whatever their kinds: a page that went wrong can't write the database without end. */
export const PER_MINUTE = 240;

/**
 * GET /api/window-use, POST /api/window-use { kind, how } and DELETE /api/window-use (behind the login). The page posts a count
 * each time a window is added or brought to the front (at most once an hour per kind and project for the front); the card in
 * Settings reads the list and resets it. Counting and resetting are the person's own (lib/personCheck.ts personRefusal: not
 * from a Claude session). Only the kind and how it came up are accepted; nothing else is read from the body or kept.
 */
export async function routes(app: FastifyInstance, ctx: Ctx, _f: FeatureHandle): Promise<void> {
  let windowStart = 0;
  let taken = 0;
  const notPerson = async (req: FastifyRequest, reply: FastifyReply) => {
    const no = await personRefusal(ctx, req);
    if (no) { reply.code(403).send({ error: `Only you can change the window counts. ${no}` }); return true; }
    return false;
  };

  app.get('/api/window-use', async () => ({ kinds: all(ctx.db) }));

  app.post('/api/window-use', async (req, reply) => {
    if (await notPerson(req, reply)) return reply;
    const b = (req.body ?? {}) as { kind?: unknown; how?: unknown };
    if (!isKind(b.kind)) return reply.code(400).send({ error: 'kind must be a window kind name (lower-case letters and digits, short)' });
    if (!isHow(b.how)) return reply.code(400).send({ error: 'how must be hand, group, link or front' });
    const now = Date.now();
    if (now - windowStart > 60_000) { windowStart = now; taken = 0; }
    if (++taken > PER_MINUTE) return reply.code(429).send({ error: 'Too many counts this minute' });
    return { counted: count(ctx.db, b.kind, b.how, now) };
  });

  app.delete('/api/window-use', async (req, reply) => {
    if (await notPerson(req, reply)) return reply;
    return { cleared: reset(ctx.db) };
  });
}
