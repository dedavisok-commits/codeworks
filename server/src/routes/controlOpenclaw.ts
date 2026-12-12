import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Ctx } from '../ctx.js';
import { ControlError, openclawControl, type OpenClawControl } from '../services/control/openclaw.js';

/**
 * Control tab › OpenClaw (the assistant's gateway): status, config with secrets masked, a config patch the owner previews (OpenClaw's
 * own dry run + a diff) and then applies with the preview's single-use token, pending pairings (read-only: approving is
 * In OpenClaw itself) and logs. All behind app.ts's cookie + CSRF gate. Nothing here restarts anything.
 */
export function controlOpenclawPlugin(svc: OpenClawControl) {
  return async function controlOpenclawRoutes(app: FastifyInstance, _ctx: Ctx): Promise<void> {
    const base = '/api/control/openclaw';
    /** ControlError → its status and { error }; anything else goes to the app's error handler. */
    const guarded = async (reply: FastifyReply, fn: () => Promise<unknown>) => {
      try { return await fn(); } catch (e) {
        if (e instanceof ControlError) return reply.code(e.statusCode).send({ error: e.message });
        throw e;
      }
    };

    app.get(`${base}/status`, async () => svc.status());
    app.get(`${base}/config`, async () => svc.config());
    app.post(`${base}/config/preview`, async (req, reply) => guarded(reply, () => {
      const b = req.body as { patch?: unknown; saveAs?: unknown } | undefined;
      return svc.previewConfigPatch(b?.patch, b?.saveAs);
    }));
    app.post(`${base}/config/apply`, async (req, reply) => guarded(reply, () => svc.applyConfigPatch((req.body as { token?: unknown } | undefined)?.token)));
    app.get(`${base}/pairings`, async () => svc.pairings());
    app.get(`${base}/logs`, async (req) => {
      const { lines } = req.query as { lines?: string };
      return svc.logs(lines === undefined ? 200 : Number(lines));
    });
  };
}

export default controlOpenclawPlugin(openclawControl);
