import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { featureOn } from '../features/loader.js';
import { recordBeat } from '../features/watch-my-site/store.js';
import { cameViaApache } from '../lib/viaApache.js';

/**
 * POST /api/mod/heartbeat (Watch my site): a scheduled job calls it when it finishes, with its private token in the
 * X-Heartbeat header (a token in the address would land in logs; the logger redacts the header too). A job has no login, so app.ts
 * lets this exact route past the login like the other /api/mod/ routes (the one exception the core makes for a feature). THE TOKEN IS THE AUTHENTICATION (only a hash of it is kept). The checks that the call comes from a loopback
 * address and did not come through Apache are a second layer, and Apache's config refuses /api/mod/ from outside as well. While
 * the feature is off it answers the loader's marked 404. The token is checked first, so a right token is always accepted
 * (never 429) and local junk can never block a real heartbeat. Only wrong ones are counted, per source address, and past
 * MAX_BAD a minute from one address a wrong one is answered 429 until that address's minute is over. The source is the
 * address alone, not the port: a new connection must not reset the count. Only loopback addresses get this far, so there
 * are at most three counts.
 */
export const MAX_BAD = 30;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export default async function heartbeatRoutes(app: FastifyInstance, ctx: Ctx) {
  /** Wrong guesses this minute, per source address. */
  const bad = new Map<string, { since: number; n: number }>();
  app.post('/api/mod/heartbeat', async (req, reply) => {
    if (!featureOn('watch-my-site')) return reply.code(404).header('x-codeworks-feature-off', 'watch-my-site').send({ error: 'Not found', featureOff: 'watch-my-site' });
    if (!LOOPBACK.has(req.socket.remoteAddress ?? '') || cameViaApache(req)) return reply.code(403).send({ error: 'A heartbeat comes only from a program on this server.' });
    const now = Date.now();
    const h = req.headers['x-heartbeat'];
    const job = recordBeat(ctx, typeof h === 'string' ? h : '', now);
    if (!job) {
      const src = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, ''); // one IPv4 caller, however the socket spells it
      let c = bad.get(src);
      if (!c || now - c.since > 60_000) { c = { since: now, n: 0 }; bad.set(src, c); }
      if (c.n >= MAX_BAD) return reply.code(429).send({ error: 'Too many wrong tokens this minute.' });
      c.n++;
      return reply.code(401).send({ error: 'Unknown heartbeat token.' });
    }
    return { ok: true };
  });
}
