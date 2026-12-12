import fs from 'node:fs';
import type { ServerFeature } from '../types.js';
import securityLaneRoutes from './routes.js';
import { laneStore } from './store.js';

/**
 * Security lane: findings about the code Claude writes, in the Error inbox under the Security filter, each
 * with Fix with Claude. Two free ways in: a pattern check on each edit (patterns.ts, a short tested list; no model, no
 * download, no tokens), and a Security check button that lines /security-review up in a session's Up next and has Claude
 * record what it found with the bridge tool security_finding_add (mods/codeworks-bridge/hooks/parts/securityLane.ts). The
 * Error inbox says when checks aren't running ("Last security check: never"). The weekly deep pass (weekly.ts) is a repeating job the owner turns on from the Error inbox.
 * Rows use the source name `security`, which the free-licence code check shares. Routes in routes.ts. The web side:
 * web/src/features/security-lane/. Help: web/src/help/topics/security-lane.md.
 */
export const feature: ServerFeature = {
  id: 'security-lane',
  title: 'Security lane',
  description: "Adds a Security filter and a Security check button to the Error inbox: a free pattern check on each edit, and Claude's /security-review recorded as findings, each with Fix with Claude.",
  group: 'safety',
  edition: 'both',
  defaultOn: { home: false, clean: true },
  idea: 20,
  routes: (app, ctx) => securityLaneRoutes(app, ctx),
  stores: [{
    name: 'Security lane check times (when each project was last checked; no findings, those are Error inbox rows)',
    where: 'kv',
    perProject: true,
    eraseProject: (ctx, projectPath) => laneStore(ctx).erase(projectPath),
    exportProject: (ctx, projectPath) => {
      let real = projectPath;
      try { real = fs.realpathSync(projectPath); } catch { /* gone: its path as given */ }
      const s = laneStore(ctx).get(real);
      return Object.values(s).some((v) => v !== undefined) ? [{ path: 'security-lane.json', data: `${JSON.stringify({ project: real, ...s }, null, 2)}\n` }] : [];
    },
  }],
};
