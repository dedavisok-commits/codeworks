import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import type { FeatureHandle } from '../types.js';
import { historyOf, isRange } from './history.js';
import { dismissAlert, lastSamples, storedAlerts } from './store.js';

/**
 * GET /api/server-health/history?range=day|week|month, GET /api/server-health/alerts and POST /api/server-health/dismiss { key }
 * (behind the login). Reading is open to the login; "Not now" is the person's own (lib/personCheck.ts personRefusal: a Claude
 * session may not hide a warning about the server). Nothing here changes the server.
 */
export async function routes(app: FastifyInstance, ctx: Ctx, _f: FeatureHandle): Promise<void> {
  app.get('/api/server-health/history', async (req, reply) => {
    const range = (req.query as { range?: unknown }).range ?? 'day';
    if (!isRange(range)) return reply.code(400).send({ error: 'range must be day, week or month' });
    return historyOf(ctx, range);
  });

  app.get('/api/server-health/alerts', async () => {
    const last = lastSamples(ctx, 1)[0];
    return {
      lastReadingAt: last?.at ?? null,
      alerts: storedAlerts(ctx).filter((a) => !a.dismissed).map((a) => ({ key: a.key, kind: a.kind, level: a.level, text: a.text, detail: a.detail, since: a.since })),
    };
  });

  app.post('/api/server-health/dismiss', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can set an alert aside. ${no}` });
    const key = (req.body as { key?: unknown } | null)?.key;
    if (typeof key !== 'string' || key.length > 200) return reply.code(400).send({ error: 'key must be an alert key' });
    if (!dismissAlert(ctx, key)) return reply.code(404).send({ error: 'There is no such alert now.' });
    return { dismissed: key };
  });
}
