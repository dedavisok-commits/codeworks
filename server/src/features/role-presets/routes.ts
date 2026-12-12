import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { writeFeatureSettings } from '../loader.js';
import type { FeatureHandle } from '../types.js';
import { ROLES, pickRoleSettings, roleById, type RoleSettings } from './roles.js';
import type { RolePresetSettings } from './state.js';

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/**
 * GET  /api/role-presets          the choices (roles.ts), the choice made, and whether a first project was made
 * POST /api/role-presets/choose   { role } make a choice: only the person (lib/personCheck.ts personRefusal); writes the role's
 *                                 defaults into the settings and remembers what they were, or puts them back for "Show me
 *                                 everything" while the person has not changed them since
 *
 * Choosing changes CodeWorks' own defaults for new sessions, which is the person's decision, so a call that is not the
 * person's own (a Claude session's) is refused.
 */
export async function roleRoutes(app: FastifyInstance, ctx: Ctx, f: FeatureHandle<RolePresetSettings>): Promise<void> {
  const view = () => {
    const s = f.settings();
    return { role: s.role, firstProject: s.firstProject, roles: ROLES.map((r) => ({ id: r.id, label: r.label, summary: r.summary, windows: r.windows, layout: r.layout })) };
  };

  app.get('/api/role-presets', async () => view());

  app.post('/api/role-presets/choose', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can choose a starting role, from the Home card or Settings. ${no}` });
    const role = roleById((req.body as { role?: unknown } | null)?.role);
    if (!role) throw bad(400, 'role must be "guide" or "all"');
    const cur = f.settings();
    const now = pickRoleSettings(ctx.settings.get() as unknown as RoleSettings);
    const before = role.settings ? (cur.before ?? now) : cur.before;
    let applied = role.settings ? role.settings : cur.applied;
    const restore: Partial<RoleSettings> = {};
    let nextBefore = before;
    if (!role.settings && before && cur.applied) {
      // Back to what it was, but only for the defaults the person has not changed since "Guide me" wrote them.
      for (const k of Object.keys(cur.applied) as Array<keyof RoleSettings>) if (now[k] === cur.applied[k]) (restore as Record<string, unknown>)[k] = before[k];
      nextBefore = null; applied = null;
    }
    const record = { role: role.id, before: nextBefore, applied, firstProject: cur.firstProject };
    const change = role.settings ? { ...role.settings } : restore;
    const apply = () => { if (Object.keys(change).length) { ctx.settings.update(change); ctx.bus.broadcast({ t: 'settings' }); } }; // every open page reads the new defaults
    if (role.settings) {
      // Writing defaults: the record first (it checks, and keeps what the defaults were), then the defaults. If the second step fails,
      // the old values are still written down, and putting back only restores what still equals what was written.
      writeFeatureSettings('role-presets', record);
      apply();
    } else {
      // Putting defaults back: the defaults first, then clearing the record, so a failure leaves the record to try again from.
      apply();
      writeFeatureSettings('role-presets', record);
    }
    return view();
  });
}
