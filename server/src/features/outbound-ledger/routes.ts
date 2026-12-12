import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { ledgerFor } from './ledger.js';

/**
 * The Outbound ledger's route, behind the login: `GET /api/outbound-ledger` (the rows, newest first, at most `limit`).
 * Read only: nothing here changes or clears the record (it ages out after KEEP_DAYS), so a session can't wipe what was
 * reached, and the Tools & connectors window stays a window that only looks.
 */
export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/api/outbound-ledger', async (req) => {
    const q = (req.query ?? {}) as { limit?: unknown };
    const n = Number(q.limit);
    const limit = Number.isInteger(n) && n >= 1 && n <= 1000 ? n : 200;
    const rows = ledgerFor(ctx).list();
    return { rows: rows.slice(0, limit), total: rows.length, source: 'browser' as const };
  });

}
