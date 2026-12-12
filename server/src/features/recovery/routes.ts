import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { callingPaneOf } from '../../services/callerProcess.js';
import { MAX_BATCH, recoveryFor } from './batch.js';
import { listing } from './rows.js';

/**
 * Recovery's routes (`/api/recovery...`, behind the login). Reading is open to any signed-in call. Resuming costs usage and
 * starts processes, and Stop and Dismiss change what the person sees, so those need the person's own browser
 * (lib/personCheck.ts): a Claude session cannot resume, stop or dismiss. Only sessions on the current list can be resumed,
 * each as it was launched; the ids sent are checked against that list, not trusted.
 */
const body = (req: { body?: unknown }): Record<string, unknown> => (req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {});
/** A list of session ids, at most `max` (100 to resume; dismiss takes every row the card shows, checked against the list). */
const idsOf = (x: unknown, max = 100): string[] | null => (Array.isArray(x) && x.length <= max && x.every((i) => typeof i === 'string' && i.length > 0 && i.length <= 64) ? x as string[] : null);

/** Dismiss's cap: the card sends every row it shows when nothing is ticked, and the list itself has no cap. */
const DISMISS_MAX = 10_000;

export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const rec = () => recoveryFor(ctx);

  app.get('/api/recovery', async (req) => {
    const showHidden = (req.query as { hidden?: unknown }).hidden === '1';
    // The reasons a start failed can name folders and errors: they go to the person's browser, not to a Claude session's call.
    const fromSession = !!(await callingPaneOf(ctx.sessions, req));
    const batch = rec().view();
    if (batch && fromSession) for (const r of batch.rows) delete r.why;
    return { ...listing(ctx, { showHidden }), batch, gapSeconds: Math.round(rec().gapMs / 1000) };
  });

  app.post('/api/recovery/resume', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can resume sessions, in CodeWorks. ${no}` });
    const raw = body(req).ids;
    if (Array.isArray(raw) && raw.length > MAX_BATCH) return reply.code(400).send({ error: `You can resume at most ${MAX_BATCH} sessions at a time. Pick ${MAX_BATCH} or fewer, then the rest once they have started.` });
    const ids = idsOf(raw);
    if (!ids || !ids.length) return reply.code(400).send({ error: 'Pick the sessions to resume (a list of their ids).' });
    const ok = new Map(listing(ctx, { showHidden: true }).rows.map((r) => [r.id, r]));
    const bad = ids.find((i) => !ok.has(i));
    if (bad) return reply.code(404).send({ error: 'One of those is no longer on the list. Reload it and pick again.' });
    const noConv = ids.find((i) => ok.get(i)!.noConversation);
    if (noConv) return reply.code(409).send({ error: "One of those has no saved conversation any more, so it can't be resumed." });
    try { return { ok: true, batch: rec().begin(ids) }; }
    catch (e) { return reply.code((e as { statusCode?: number }).statusCode ?? 500).send({ error: (e as Error).message }); }
  });

  app.post('/api/recovery/stop', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can stop a recovery, in CodeWorks. ${no}` });
    return { ok: true, stopped: rec().stop() };
  });

  /** Take sessions off the list for good (they stay in History). `ids` left out: everything listed now. */
  app.post('/api/recovery/dismiss', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can dismiss the list, in CodeWorks. ${no}` });
    const b = body(req);
    const listed = listing(ctx, { showHidden: true }).rows.map((r) => r.id);
    let ids: string[];
    if (b.ids === undefined) ids = listed; else { const got = idsOf(b.ids, DISMISS_MAX); if (!got) return reply.code(400).send({ error: 'ids is a list of session ids.' }); const on = new Set(listed); ids = got.filter((i) => on.has(i)); }
    let n = 0;
    for (const id of ids) if (ctx.sessions.clearLost(id)) n++;
    return { ok: true, dismissed: n };
  });
}
