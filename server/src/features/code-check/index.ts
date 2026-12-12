import type { ServerFeature } from '../types.js';
import codeCheckRoutes from './routes.js';
import { runs } from './runner.js';
import { codeCheckStore } from './store.js';

/**
 * Free-licence code check: a Code check button in the Error inbox runs Opengrep (LGPL-2.1, a Semgrep fork)
 * with a short set of rules CodeWorks wrote itself, and files what matches under Security. No model is involved, so it costs no
 * tokens. Opengrep is put on the server by a pinned install step (deploy/install/steps/165-opengrep.*); it is never downloaded
 * while CodeWorks runs. It runs through lib/commandRunner.ts (bubblewrap required). Rows use source `security`.
 * Routes in routes.ts, the run in runner.ts. The web side: web/src/features/code-check/. Help: web/src/help/topics/code-check.md.
 */
export const feature: ServerFeature = {
  id: 'code-check',
  title: 'Free-licence code check',
  description: 'Adds a Code check button to the Error inbox that scans the project with Opengrep and CodeWorks\' own rules and files what matches under Security, at no token cost.',
  group: 'safety',
  edition: 'both',
  defaultOn: { home: false, clean: true },
  idea: 73,
  routes: (app, ctx) => codeCheckRoutes(app, ctx),
  service: () => () => runs.cancelAll(),
  stores: [{
    name: 'Code check results (when each project was last scanned and what came of it; no finding text)',
    where: 'kv',
    perProject: true,
    eraseProject: (ctx, projectPath) => codeCheckStore(ctx).erase(projectPath),
    exportProject: (ctx, projectPath) => {
      const s = codeCheckStore(ctx).get(projectPath);
      return s ? [{ path: 'code-check.json', data: `${JSON.stringify({ project: projectPath, ...s }, null, 2)}\n` }] : [];
    },
  }],
};
