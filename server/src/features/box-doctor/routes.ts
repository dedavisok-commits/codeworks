import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import type { FeatureHandle } from '../types.js';
import { BundleRefused, buildBundle } from './bundle.js';
import { NOT_CHECKED, runChecks, type Row } from './checks.js';
import { gather } from './gather.js';

/** An answer is kept this long, so the page and the download agree and a repeated press costs nothing. */
export const KEEP_MS = 10_000;

/**
 * GET /api/box-doctor (the rows) and GET /api/box-doctor/bundle (the masked report as a text download), behind the login. Read
 * only: the checks read files and what CodeWorks knows, on request and never on a timer, and nothing is changed or sent.
 */
export async function routes(app: FastifyInstance, ctx: Ctx, _f: FeatureHandle): Promise<void> {
  type Kept = { at: number; rows: Row[] };
  let kept: Kept | null = null;
  let inflight: Promise<Kept> | null = null;
  const current = async (): Promise<Kept> => {
    if (kept && Date.now() - kept.at < KEEP_MS) return kept;
    if (!inflight) inflight = gather(ctx).then((r): Kept => { const k = { at: Date.now(), rows: runChecks(r) }; kept = k; return k; }).finally(() => { inflight = null; });
    return inflight;
  };

  app.get('/api/box-doctor', async () => {
    const c = await current();
    return { at: c.at, rows: c.rows, notChecked: NOT_CHECKED };
  });

  app.get('/api/box-doctor/bundle', async (_req, reply) => {
    // The rows the page shows are the last ones made, however old: the report matches what the person saw.
    const c = kept ?? await current();
    try {
      const text = buildBundle(c.rows, c.at);
      const day = new Date(c.at).toISOString().slice(0, 10).replace(/-/g, '');
      return reply.header('content-type', 'text/plain; charset=utf-8').header('content-disposition', `attachment; filename="box-doctor-${day}.txt"`).header('cache-control', 'no-store').send(text);
    } catch (e) {
      if (e instanceof BundleRefused) return reply.code(422).send({ error: e.message });
      throw e;
    }
  });
}
