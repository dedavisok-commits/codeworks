import type { ServerFeature } from '../types.js';
import { DEFAULT_SETTINGS, parseSettings, type RiskSettings } from './classes.js';
import { riskRoutes } from './routes.js';

/**
 * Risk-tiered approvals (Safety). Normal edits stay as the session's Mode has them; a short list of dangerous
 * classes (deleting in bulk, force-pushing, changing a database, deploying, skipping checks) is held before it runs: a
 * restore point of the project is taken, and the person types a word on a card to let it run. The classifier and the hold
 * are the bridge mod's (mods/codeworks-bridge/hooks/risk.ts and parts/riskApprovals.ts); the holds are holds.ts; the card
 * and the settings card are web/src/features/risk-approvals/. Off at home (the owner's own typed go-ahead approves), on in
 * the clean edition.
 */
export const feature: ServerFeature<RiskSettings> = {
  id: 'risk-approvals',
  title: 'Risk-tiered approvals',
  description: 'Holds dangerous shell commands (bulk deletes, force-pushes, database changes, deploys, skipped checks) until you type a word to approve them, with a restore point taken first.',
  group: 'safety',
  edition: 'both',
  defaultOn: { home: false, clean: true },
  idea: 70,
  settings: { defaults: DEFAULT_SETTINGS, parse: parseSettings },
  routes(app, ctx, f) { return riskRoutes(app, ctx, f); },
  // No store: held commands live only in memory while they wait (an hour after their answer at most); the restore points
  // they take belong to the Restore points store.
};
