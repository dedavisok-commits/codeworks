import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Ctx } from '../ctx.js';
import { BoxControl, BoxError } from '../services/control/box.js';

/**
 * Control tab, this server column (/api/control/box): a read-only overview of the box, plus two changes that only run
 * after a preview and the owner's confirm (restart an allowlisted service; take an LVM snapshot with `snap`). The preview
 * returns the exact command and a single-use token (10 minutes); apply runs exactly that command and nothing else.
 * Login and CSRF are enforced for every /api route by app.ts.
 */
export function controlBoxRoutesFor(box: BoxControl) {
  return async function controlBoxRoutes(app: FastifyInstance, _ctx: Ctx): Promise<void> {
    const handle = async <T>(reply: FastifyReply, f: () => Promise<T>) => {
      try { return await f(); } catch (e) {
        if (e instanceof BoxError) return reply.code(e.statusCode).send({ error: e.message, ...e.extra });
        throw e;
      }
    };

    /** Host, load, memory, disks, snapshots, Tailscale, firewall, services, certificates, cron. Cached 15 s; ?fresh=1 re-reads. */
    app.get('/api/control/box/overview', async (req) => {
      const { fresh } = req.query as { fresh?: string };
      return box.overview(fresh === '1' || fresh === 'true');
    });

    /** { unit, action: 'restart' } → { command, effect, token, unit, state, dropsConnection } */
    app.post('/api/control/box/service/preview', async (req, reply) => handle(reply, () => box.previewService(req.body)));
    /** { token } → { ok, output, unit, state } */
    app.post('/api/control/box/service/apply', async (req, reply) => handle(reply, () => box.applyService(req.body)));
    /** {} → { command, effect, token, name, size, vgFree, warning? } */
    app.post('/api/control/box/snapshot/preview', async (_req, reply) => handle(reply, () => box.previewSnapshot()));
    /** { token } → { ok, output, name, warnings } */
    app.post('/api/control/box/snapshot/apply', async (req, reply) => handle(reply, () => box.applySnapshot(req.body)));
  };
}

export default async function controlBoxRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  await controlBoxRoutesFor(new BoxControl())(app, ctx);
}
