import type { ServerFeature } from '../types.js';
import { EDU_DEFAULT } from '../types.js';
import { resetStarterRoutes } from './routes.js';

/**
 * Reset to starter: a pinned "starter" restore point per project, and a Reset to starter button that
 * puts the project's files back to it after copying the ones it overwrites or deletes into .codeworks/reset/<date-time>/.
 * The starter's keeping (never pruned) and the reset itself are in services/restorePoints.ts; the teacher's setting is
 * policy.ts (its hook for Course kit, is described there). The window's row is web/src/features/reset-starter/.
 */
export const feature: ServerFeature = {
  id: 'reset-starter',
  title: 'Reset to starter',
  description: 'Lets a project keep its starting files as a pinned restore point, and put the project back to them, keeping a copy of the earlier work.',
  group: 'edu',
  edition: 'both',
  defaultOn: EDU_DEFAULT,
  idea: 94,
  routes(app, ctx) { return resetStarterRoutes(app, ctx); },
  stores: [{
    name: 'Copies kept by Reset to starter',
    where: 'files',
    perProject: false,
    whyNotPerProject: 'The copies are inside the project folder itself (.codeworks/reset/), so they go and travel with the project; the starter is a restore point, kept in the restore points store.',
  }],
};
