import type { ServerFeature } from '../types.js';
import { allLanes, clearLeftovers, DEFAULTS, eraseLanesOf, markInterrupted, parseSettings, pruneKept, type LaneSettings } from './lanes.js';
import { laneLaunch } from './launch.js';
import laneRoutes from './routes.js';

/**
 * Own site and database per copy: an own copy gets its own port, set as PORT for the sessions
 * started in it, and its own copy of a declared MariaDB database, made with a login that reaches only copy databases. The
 * Changes window's Copy site tab makes, shows and takes them away; the `.env` files can be copied into the copy pointed at
 * its database. The work: lanes.ts; the routes: routes.ts; the launch part: launch.ts; the web side:
 * web/src/features/lanes/. Help: web/src/help/topics/lanes.md.
 *
 * Off: no new sites, the tab goes and new sessions get no PORT. Sites and databases made before stay (a switch takes
 * nothing away); they wait for Take away when it is on again.
 */
export const feature: ServerFeature<LaneSettings> = {
  id: 'lanes',
  title: 'Own site per copy',
  description: "Gives an own copy its own port and its own copy of the project's declared database, so two copies don't share one site or one set of data.",
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 43,
  settings: { defaults: { ...DEFAULTS }, parse: parseSettings },
  routes: (app, ctx, f) => laneRoutes(app, ctx, f),
  launch: (input, ctx) => laneLaunch(input, ctx),
  service(ctx) {
    markInterrupted(ctx.kv);
    try { clearLeftovers(); } catch { /* the next start tries again */ }
    return () => undefined;
  },
  stores: [
    {
      name: 'Which copies have their own site',
      where: 'kv',
      perProject: true,
      // Each site is taken away as Take away does (its copy database dropped, a last copy kept 48 hours); one whose
      // database can't be dropped keeps its record, so Take away still can, and the store is listed as failed with why.
      eraseProject: (ctx, projectPath) => eraseLanesOf(ctx, projectPath),
      eraseNote: 'each copy site is taken away: a full copy of its copy database is kept 48 hours, then deleted, and the copy database is dropped',
      exportProject: (ctx, projectPath) => {
        const list = allLanes(ctx.kv).filter((l) => l.project === projectPath);
        return list.length ? [{ path: 'lanes.json', data: JSON.stringify(list, null, 2) + '\n' }] : [];
      },
    },
    {
      name: "Last copies of copy databases taken away (48 hours)",
      where: 'files',
      perProject: false,
      whyNotPerProject: 'They are safety copies kept 48 hours after a site was taken away, then pruned; they hold the database\'s real data, so they are never exported.',
      prune: (_ctx, now) => pruneKept(now),
    },
  ],
};
