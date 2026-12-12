import type { ServerFeature } from '../types.js';
import { cancelAllJudges } from './bakeoff.js';
import bakeOffRoutes from './routes.js';
import { eraseProject, ofProject } from './store.js';

/**
 * Bake-off: one task tried in two or three own copies at once, with different models, effort or an extra
 * line, all from one base commit; a cost preview first; a side-by-side view of each lane's work and the judge command's
 * result (run by CodeWorks in each copy); Land merges the copy picked. Needs Own-copy sessions. The work:
 * bakeoff.ts; the record: store.ts; the routes: routes.ts; the window: web/src/features/bake-off/. Help:
 * web/src/help/topics/bakeoff.md.
 *
 * Off: the window goes and nothing new starts; a judge run going stops. Lanes already started run on (their sessions and
 * copies are ordinary own-copy sessions).
 */
export const feature: ServerFeature = {
  id: 'bake-off',
  title: 'Bake-off',
  description: 'Tries one task in two or three own copies at once, with different models or approaches, then compares them side by side and lands the one you pick.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 44,
  routes: (app, ctx) => bakeOffRoutes(app, ctx),
  service() { return () => cancelAllJudges(); },
  stores: [{
    name: 'Bake-offs and their judge results',
    where: 'kv',
    perProject: true,
    eraseProject: (ctx, projectPath) => eraseProject(ctx.kv, projectPath),
    exportProject: (ctx, projectPath) => {
      const list = ofProject(ctx.kv, projectPath);
      return list.length ? [{ path: 'bake-offs.json', data: JSON.stringify(list, null, 2) + '\n' }] : [];
    },
  }],
};
