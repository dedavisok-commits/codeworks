import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { errorInbox, type ErrorStatus } from '../services/errorInbox.js';

const STATUSES = new Set<ErrorStatus>(['open', 'fixed', 'ignored']);
const bad = (msg: string, statusCode = 400) => Object.assign(new Error(msg), { statusCode });

/** Error inbox: the list, one entry's detail (samples and the code around it), and marking fixed / ignored / open. */
export default async function errorRoutes(app: FastifyInstance, ctx: Ctx) {
  const inbox = errorInbox(ctx);
  const idOf = (req: { params: unknown }) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id) || id < 1) throw bad('Bad id');
    return id;
  };

  app.get('/api/errors', async (req) => {
    const q = req.query as { project?: string; source?: string; status?: string };
    const str = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : undefined);
    return inbox.list({ project: str(q.project, 80), source: str(q.source, 16), status: str(q.status, 10) ?? 'open' });
  });

  app.get('/api/errors/summary', async () => inbox.summary());

  app.get('/api/errors/:id', async (req) => {
    const d = inbox.detail(idOf(req));
    if (!d) throw bad('That error is no longer in the inbox', 404);
    return d;
  });

  app.post('/api/errors/:id/status', async (req) => {
    const status = (req.body as { status?: unknown } | undefined)?.status;
    if (typeof status !== 'string' || !STATUSES.has(status as ErrorStatus)) throw bad('status must be open, fixed or ignored');
    if (!inbox.setStatus(idOf(req), status as ErrorStatus)) throw bad('That error is no longer in the inbox', 404);
    return { ok: true };
  });
}
