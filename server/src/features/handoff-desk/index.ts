import fs from 'node:fs';
import type { ServerFeature } from '../types.js';
import handoffDeskRoutes from './routes.js';
import { deskStore } from './store.js';

/**
 * Handoff Desk: a session that finds work for another project drops a request with the bridge tool
 * handoff_request (mods/codeworks-bridge/hooks/parts/handoffDesk.ts) instead of a paste-this block; the owner reads the
 * whole prompt in the Handoff Desk window, can edit it, and presses Send to put it in a session of that project's Up next.
 * Nothing is sent without his press. checks.ts holds the checks (hands-off targets, the target's own project, sizes,
 * masking), store.ts the private file, routes.ts the tool's route and the owner's person-only routes, needs.ts the Needs
 * you rows. Help: web/src/help/topics/handoffdesk.md. The web side: web/src/features/handoff-desk/.
 */
export const feature: ServerFeature = {
  id: 'handoff-desk',
  title: 'Handoff Desk',
  description: "Lets a session hand work for another project to a Handoff Desk window, where you read the request and press Send to put it in that project's Up next.",
  group: 'sess',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 33,
  routes: (app, ctx) => handoffDeskRoutes(app, ctx),
  stores: [{
    name: 'Handoff Desk requests waiting for your Send',
    where: 'files',
    perProject: true,
    prune: (ctx, now) => deskStore(ctx).prune(now),
    eraseProject: (ctx, projectPath) => {
      let real = projectPath;
      try { real = fs.realpathSync(projectPath); } catch { /* gone: its path as given */ }
      deskStore(ctx).eraseProject(real);
      if (real !== projectPath) deskStore(ctx).eraseProject(projectPath);
    },
    exportProject: (ctx, projectPath) => {
      let real = projectPath;
      try { real = fs.realpathSync(projectPath); } catch { /* gone: its path as given */ }
      const requests = deskStore(ctx).ofProject(real);
      return requests.length ? [{ path: 'requests.json', data: `${JSON.stringify({ project: real, requests }, null, 2)}\n` }] : [];
    },
  }],
};
