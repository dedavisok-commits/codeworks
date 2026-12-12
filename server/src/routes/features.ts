import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../ctx.js';
import { FEATURE_SETTINGS_MAX, featureInfos, featuresOn, readFeatureSettings, setFeatureOn, setGroupOn, writeFeatureSettings } from '../features/loader.js';
import { personRefusal } from '../lib/personCheck.js';
import { guardIngest } from './hooks.js';

/**
 * Feature switches and settings (lane 1A): the list with each feature's state,
 * the switches, each feature's own settings, and the bridge mod's question "which features are on?".
 *
 * The switches and the settings are the person's own: every change (PUT /api/features, PUT /api/features/:id/settings)
 * needs positive proof that it came from the person's browser (lib/personCheck.ts personRefusal: the login and its CSRF
 * token, Apache's device stamp on a connection Apache owns, or the Access pass on a clean server, and not a Claude
 * session's programs). The login and the token alone are readable by a session (same Unix user), and a session that could
 * switch off a Safety feature would lift the limits that hold it. "Can't tell" is a 403 and nothing changes. Reading the
 * list and the settings stays as it was. Honest limit (as for the Done gate): a session that can use sudo, or run code as
 * www-data, can get past it.
 */
export default async function featureRoutes(app: FastifyInstance, ctx: Ctx) {
  /** The refusal for a change that isn't the person's own, or null when it is. */
  const notPerson = async (req: FastifyRequest, reply: FastifyReply) => {
    const no = await personRefusal(ctx, req);
    if (no) { reply.code(403).send({ error: `Only you can change this, in Settings › Features. ${no}` }); return true; }
    return false;
  };
  const fail = (reply: FastifyReply, e: unknown) => {
    const code = (e as { statusCode?: number }).statusCode;
    if (!code) throw e;
    return reply.code(code).send({ error: (e as Error).message });
  };

  app.get('/api/features', async () => ({ features: featureInfos() }));

  // { id, on } flips one feature's switch; { group: 'edu', on } flips the Education group's one switch.
  app.put('/api/features', async (req, reply) => {
    if (await notPerson(req, reply)) return reply;
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as { id?: unknown; group?: unknown; on?: unknown };
    if (typeof b.on !== 'boolean') return reply.code(400).send({ error: '`on` must be true or false.' });
    try {
      if (typeof b.group === 'string') await setGroupOn(b.group, b.on);
      else if (typeof b.id === 'string') await setFeatureOn(b.id, b.on);
      else return reply.code(400).send({ error: 'Name a feature (`id`) or the Education group (`group`).' });
    } catch (e) { return fail(reply, e); }
    return { features: featureInfos() };
  });

  app.get('/api/features/:id/settings', async (req, reply) => {
    const r = readFeatureSettings((req.params as { id: string }).id);
    if (!r) return reply.code(404).send({ error: 'Not found' });
    return r;
  });

  app.put('/api/features/:id/settings', { bodyLimit: FEATURE_SETTINGS_MAX + 1024 }, async (req, reply) => {
    if (await notPerson(req, reply)) return reply;
    try { return { value: writeFeatureSettings((req.params as { id: string }).id, req.body) }; } catch (e) { return fail(reply, e); }
  });

  // The bridge mod (hooks/parts/kit.ts isOn): with the hook key, from this box only. It reveals only which features are
  // on, so a session CodeWorks doesn't know yet (its first hook can come later) is still answered.
  app.post('/api/mod/features', async (req, reply) => {
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const sid = typeof b.sessionId === 'string' ? b.sessionId.slice(0, 64) : '';
    if (!guardIngest(ctx, req, 'bridge', sid)) return reply.code(401).send({ error: 'unauthorized' });
    return { on: featuresOn() };
  });
}
