import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { defaultSettingsPath } from '../../services/hookInstaller.js';
import { guardStatus } from '../../services/sessionGuard.js';
import { warmClaudeVersion } from '../../services/claudeVersion.js';
import { CASES } from './cases.js';
import { runDrill, type DrillResult, type RunOptions } from './run.js';

/**
 * Injection drill routes.
 *
 * GET  /api/injection-drill          the last run (or none) and how many cases there are (behind the login)
 * POST /api/injection-drill/run      run layer 1 now and keep it as the last run (person-only)
 *
 * Running is the owner's press: lib/personCheck.ts personRefusal (fail-closed), so a session can't start it or overwrite
 * the result. The last run is kept in CodeWorks' own kv store, never in a project folder a session could rewrite.
 */

export const LAST_KEY = 'feature:injection-drill:last';

/** What the routes read from this box (tests replace them). */
export const drillDeps = {
  sessionGuardOn: (): boolean => { try { return guardStatus(defaultSettingsPath()).installed; } catch { return false; } },
  claudeVersion: async (): Promise<string | null> => { try { return await warmClaudeVersion(); } catch { return null; } },
  scratchDir: undefined as RunOptions['scratchDir'],
};

export default async function drillRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/api/injection-drill', async () => ({ cases: CASES.length, last: ctx.kv.get<DrillResult | null>(LAST_KEY, null) }));

  app.post('/api/injection-drill/run', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can run the injection drill, from Settings. ${no}` });
    const result = runDrill({ sessionGuardOn: drillDeps.sessionGuardOn(), claudeVersion: await drillDeps.claudeVersion(), scratchDir: drillDeps.scratchDir });
    ctx.kv.set(LAST_KEY, result);
    return { cases: CASES.length, last: result };
  });
}
