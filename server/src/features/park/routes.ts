import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { callingPaneOf } from '../../services/callerProcess.js';
import { MAX_ROWS, parkerFor } from './parker.js';

/**
 * Park the fleet's routes (`/api/park...`, behind the login). Reading is open to any signed-in call (the reasons a row failed
 * go to the person's browser, not to a Claude session's call). Parking asks every chosen session for a turn of work and bringing
 * back starts processes, so every change needs the person's own browser (lib/personCheck.ts): a Claude session can neither park
 * nor bring back. The ids sent are checked against what Park may ask now, not trusted.
 */
const body = (req: { body?: unknown }): Record<string, unknown> => (req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {});
const idsOf = (x: unknown): string[] | null => (Array.isArray(x) && x.length <= 100 && x.every((i) => typeof i === 'string' && i.length > 0 && i.length <= 64) ? x as string[] : null);
const fail = (reply: { code(n: number): { send(b: unknown): unknown } }, e: unknown) => reply.code((e as { statusCode?: number }).statusCode ?? 500).send({ error: (e as Error).message });

export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const parker = () => parkerFor(ctx);
  const gate = async (req: Parameters<typeof personRefusal>[1], reply: { code(n: number): { send(b: unknown): unknown } }, what: string) => {
    const no = await personRefusal(ctx, req);
    if (no) { reply.code(403).send({ error: `Only you can ${what}, in CodeWorks. ${no}` }); return false; }
    return true;
  };

  app.get('/api/park', async (req) => {
    const q = req.query as { hidden?: unknown; sheet?: unknown };
    const showHidden = q.hidden === '1';
    const fromSession = !!(await callingPaneOf(ctx.sessions, req));
    const state = parker().view();
    // A Claude session sees the state only (no reasons, no counts, no git facts).
    if (fromSession) { if (state) for (const r of Object.values(state.rows)) delete r.why; return { state }; }
    const gapSeconds = Math.round(parker().gapMs / 1000);
    // The plain poll gives the state and the counts; the git facts are for the sheet, asked for when it opens.
    if (q.sheet === '1') return { picked: await parker().pick(showHidden), counts: await parker().counts(showHidden), state, gapSeconds };
    return { counts: await parker().counts(showHidden), state, gapSeconds };
  });

  app.post('/api/park/start', async (req, reply) => {
    if (!(await gate(req, reply, 'park the fleet'))) return;
    const b = body(req);
    const ids = idsOf(b.ids);
    if (!ids || !ids.length) return reply.code(400).send({ error: 'Pick the sessions to park (a list of their ids).' });
    if (new Set(ids).size > MAX_ROWS) return reply.code(400).send({ error: `At most ${MAX_ROWS} sessions can be parked at once.` });
    try { return { ok: true, state: await parker().start(ids, b.hidden === true) }; } catch (e) { return fail(reply, e); }
  });

  app.post('/api/park/skip', async (req, reply) => {
    if (!(await gate(req, reply, 'skip a session'))) return;
    const id = body(req).id;
    if (typeof id !== 'string' || !id || id.length > 64) return reply.code(400).send({ error: 'Name the session (its id).' });
    try { return { ok: true, state: parker().skip(id) }; } catch (e) { return fail(reply, e); }
  });

  app.post('/api/park/back', async (req, reply) => {
    if (!(await gate(req, reply, 'bring sessions back'))) return;
    const b = body(req);
    const ids = b.ids === undefined ? undefined : idsOf(b.ids);
    if (ids === null) return reply.code(400).send({ error: 'ids is a list of session ids.' });
    try { return { ok: true, state: parker().bringBack(ids) }; } catch (e) { return fail(reply, e); }
  });

  app.post('/api/park/stop', async (req, reply) => {
    if (!(await gate(req, reply, 'stop bringing sessions back'))) return;
    return { ok: true, stopped: parker().stop() };
  });

  app.post('/api/park/clear', async (req, reply) => {
    if (!(await gate(req, reply, 'clear the park list'))) return;
    try { parker().clear(); return { ok: true }; } catch (e) { return fail(reply, e); }
  });
}
