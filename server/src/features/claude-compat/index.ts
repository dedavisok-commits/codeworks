import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { PIN_RECORD_KEY, bindPinRecord, compatOf } from '../../services/compat/pin.js';
import { warmClaudeVersion } from '../../services/claudeVersion.js';
import type { FeatureHandle, ServerFeature } from '../types.js';

/**
 * The compatibility check (which Claude Code version was tested), the part both editions have (its first step, is the rented servers' freeze,
 * home only). CodeWorks reads Claude Code's hooks, logs and screen text, and some of that matching is exact, so a Claude
 * Code newer than the one this CodeWorks was tested with can break it. This tells which version was tested
 * (deploy/install/claude-code.json, or the owner's own pin) and warns when the Claude Code on this server is newer.
 * It only reads: nothing is held back, updated or stopped. Always on: it has no switch.
 */
export const feature: ServerFeature = {
  id: 'claude-compat',
  title: 'Compatibility check',
  description: 'Shows which Claude Code version this CodeWorks was tested with and warns when the one installed is newer.',
  group: 'none',
  edition: 'both',
  idea: 1,
  // The owner's pin is the record the person-checked route, or home's automatic check, made in the database (services/compat/pin.ts).
  service(ctx: Ctx) {
    bindPinRecord(() => ctx.kv.get<unknown>(PIN_RECORD_KEY, null));
    return () => bindPinRecord(null);
  },
  async routes(app: FastifyInstance, _ctx: Ctx, _f: FeatureHandle) {
    // GET /api/claude-compat (behind the login): the installed Claude Code against the tested one.
    app.get('/api/claude-compat', async () => compatOf(await warmClaudeVersion()));
  },
};
