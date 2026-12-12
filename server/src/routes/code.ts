import type { FastifyReply } from 'fastify';
import type { RoutePlugin } from '../app.js';
import { CodeExtError, installExtension, listExtensions, uninstallExtension } from '../services/code/extensions.js';
import { EXT_ID_RE } from '../services/code/pins.js';
import { registerCodeProxy } from '../services/code/proxy.js';
import { codeStatus } from '../services/code/status.js';

/**
 * The Code window's routes: code-server's status, and the checked add-on list with its
 * Install and Remove buttons. The proxy that carries the editor itself is registered here too (services/code/proxy.ts).
 * app.ts has already checked the login, and the CSRF token on POST.
 */
const codeRoutes: RoutePlugin = async (app, ctx) => {
  const fail = (reply: FastifyReply, e: unknown) => {
    if (!(e instanceof CodeExtError)) throw e;
    return reply.code(e.status).send({ error: e.message });
  };
  /** The :id from the address, lower-cased, or null when it isn't the shape of an add-on id. */
  const idOf = (v: unknown): string | null => {
    const id = typeof v === 'string' ? v.toLowerCase() : '';
    return id.length <= 120 && EXT_ID_RE.test(id) ? id : null;
  };

  app.get('/api/code/status', async () => codeStatus());

  app.get('/api/code/extensions', async (_req, reply) => {
    try { return await listExtensions(); } catch (e) { return fail(reply, e); }
  });

  app.post<{ Params: { id: string } }>('/api/code/extensions/:id/install', async (req, reply) => {
    const id = idOf(req.params.id);
    if (!id) return reply.code(400).send({ error: 'That is not an add-on id (it looks like publisher.name).' });
    try {
      const r = await installExtension(id);
      return { ok: true, items: r.items, others: r.others };
    } catch (e) { return fail(reply, e); }
  });

  app.post<{ Params: { id: string } }>('/api/code/extensions/:id/uninstall', async (req, reply) => {
    const id = idOf(req.params.id);
    if (!id) return reply.code(400).send({ error: 'That is not an add-on id (it looks like publisher.name).' });
    try {
      const r = await uninstallExtension(id);
      return { ok: true, items: r.items, others: r.others };
    } catch (e) { return fail(reply, e); }
  });

  await registerCodeProxy(app, ctx);
};

export default codeRoutes;
