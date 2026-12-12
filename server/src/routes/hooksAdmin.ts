import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { HOOK_TOKEN } from '../config.js';
import { defaultSettingsPath, install, status, uninstall } from '../services/hookInstaller.js';
import { guardStatus, installGuard, uninstallGuard } from '../services/sessionGuard.js';
import type { Ctx } from '../ctx.js';
import { personRefusal } from '../lib/personCheck.js';
import { hearing } from '../services/hearing.js';
import { warmClaudeVersion } from '../services/claudeVersion.js';
import { compatOf } from '../services/compat/pin.js';

/**
 * Manage the hook entries in ~/.claude/settings.json: CodeWorks' reporting hooks, and the session guard (which refuses
 * commands that would end every session). Session + CSRF protected like every other /api route.
 */
export default async function hooksAdminRoutes(app: FastifyInstance, ctx: Ctx) {
  const wrap = (fn: () => unknown | Promise<unknown>) => async (_req: unknown, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => {
    try { return await fn(); } catch (e) { return reply.code(500).send({ error: (e as Error).message }); }
  };
  // Besides the hooks: the last settings changes Claude Code reported under running sessions (ConfigChange), newest
  // first. CodeWorks' own writes (by_codeworks) aren't news. `claude --version` is asked without blocking (services/claudeVersion.ts).
  app.get('/api/hooks/status', wrap(async () => {
    const version = await warmClaudeVersion();
    return {
    ...status(defaultSettingsPath(), version),
    // The Claude Code version this CodeWorks was tested with, against the one installed; left out when it can't be worked out
    // (a shipped pin file that can't be read must not take the hooks card down).
    compat: (() => { try { return compatOf(version); } catch { return undefined; } })(),
    configChanges: ctx.events.query({ kind: 'config_change', limit: 50 })
      .filter((e) => !(e.payload as { by_codeworks?: unknown } | null)?.by_codeworks)
      .reverse().slice(0, 5)
      .map((e) => ({ at: e.ts, session: e.session_id, summary: e.summary })),
    };
  }));
  // After either, "Can CodeWorks hear Claude?" looks again at once, so the title bar's alert goes (or comes) straight away.
  const recheck = <T>(r: T): T => { try { hearing(ctx).check(); } catch { /* the regular check tries again */ } return r; };
  app.post('/api/hooks/install', wrap(async () => recheck(install(defaultSettingsPath(), HOOK_TOKEN, { claudeVersion: await warmClaudeVersion() }))));
  // Removing CodeWorks' hooks or the session guard lifts what watches and holds the sessions: the owner's only, from their
  // browser (lib/personCheck.ts personRefusal; the login and its token alone are readable by a session's programs). Honest
  // limit (as for the Done gate): a session that can use sudo, run code as www-data, or edit Claude Code's settings file
  // itself, can get past it.
  const person = (fn: () => unknown | Promise<unknown>) => async (req: FastifyRequest, reply: FastifyReply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can remove this, in Settings, from your browser. ${no}` });
    return wrap(fn)(req, reply);
  };
  app.post('/api/hooks/uninstall', person(async () => recheck(uninstall(defaultSettingsPath(), await warmClaudeVersion()))));
  app.get('/api/hooks/guard/status', wrap(() => guardStatus(defaultSettingsPath())));
  app.post('/api/hooks/guard/install', wrap(() => installGuard(defaultSettingsPath())));
  app.post('/api/hooks/guard/uninstall', person(() => uninstallGuard(defaultSettingsPath())));
}
