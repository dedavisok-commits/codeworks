import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { quietRefusals } from '../loader.js';
import { TELEMETRY_FEATURE } from '../telemetry.js';
import { claimedSession, parseLogs, parseMetrics, type Parsed } from './otlp.js';
import { buildReport } from './report.js';
import { REMOVED_KEY, dayOf, eraseAll, firstDay, record, totalsSince } from './store.js';

/**
 * The usage ledger's routes. `POST /api/mod/usage-ledger/metrics` and `/logs` are where Claude Code's own telemetry arrives
 * (http/json, loopback only): the loader checks the session's key and the session it names before the handler runs
 * (modClaimedSession), and a failed or refused export never reaches Claude, which only sees a status. Bodies are cut at 1 MB.
 * `GET /api/usage-ledger?days=7|30|90` is the report (behind the login). `DELETE /api/usage-ledger` removes everything and is
 * the person's own (lib/personCheck.ts): a Claude session's call is refused.
 */
export const BODY_LIMIT = 1024 * 1024;
export const PERIODS = [7, 30, 90] as const;

export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const take = (parse: (b: unknown, s: string, now: number) => Parsed) => async (req: { body?: unknown }) => {
    const body = req.body;
    const sid = claimedSession(body);
    const v = sid ? ctx.sessions.get(sid) : undefined;
    if (!v) return {};
    try {
      const now = Date.now();
      const p = parse(body, sid, now);
      record(ctx.db, p.deltas, v.project || '', v.account ?? '', now);
    } catch (e) { ctx.health.lastError = { message: `usage ledger: ${(e as Error).message}`, at: Date.now() }; }
    return {};
  };
  app.post('/api/mod/usage-ledger/metrics', { bodyLimit: BODY_LIMIT }, take(parseMetrics));
  app.post('/api/mod/usage-ledger/logs', { bodyLimit: BODY_LIMIT }, take(parseLogs));

  app.get('/api/usage-ledger', async (req) => {
    const q = Number((req.query as { days?: unknown }).days);
    const days = (PERIODS as readonly number[]).includes(q) ? q : 7;
    const from = dayOf(Date.now() - (days - 1) * 86_400_000);
    return { ...buildReport(totalsSince(ctx.db, from), days, from, firstDay(ctx.db), ctx.kv.get<string | null>(REMOVED_KEY, null)), refused: quietRefusals(TELEMETRY_FEATURE) };
  });

  app.delete('/api/usage-ledger', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can delete the ledger, in CodeWorks. ${no}` });
    const deleted = eraseAll(ctx.db);
    ctx.kv.set(REMOVED_KEY, null); // the ledger starts over
    return { deleted };
  });
}
