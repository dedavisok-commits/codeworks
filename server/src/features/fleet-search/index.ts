import type { ServerFeature } from '../types.js';
import { startIndexer } from './indexer.js';
import fleetSearchRoutes from './routes.js';
import { eraseProjectRows, migrate, pruneErased, pruneIndex } from './store.js';

/**
 * Fleet search: a search over what Claude did in every session (the commands it ran, the files it read or
 * changed, what it searched for and fetched), from a masked, cut-down copy of CodeWorks' own event record kept in an SQLite
 * full-text index (store.ts, build.ts, indexer.ts). Home's card "What Claude did" searches it (web/src/features/fleet-search/).
 * No AI calls, no transcripts read, nothing from another box indexed. Help:
 * web/src/help/topics/fleet-search.md.
 */
export const feature: ServerFeature = {
  id: 'fleet-search',
  title: 'Fleet search',
  description: "Adds a search on Home that finds the commands Claude ran and the files it touched, in the up to 100,000 most recent steps of every session, as far back as the activity record is kept (30 days unless changed in Data and retention).",
  group: 'sess',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 37,
  migrate,
  routes: (app, ctx) => fleetSearchRoutes(app, ctx),
  service: (ctx) => startIndexer(ctx),
  stores: [{
    name: 'Search index of the steps sessions took',
    where: 'db',
    perProject: true,
    prune: (ctx, now) => { pruneErased(ctx.kv, now); return pruneIndex(ctx.db, now); },
    eraseProject: (ctx, projectPath) => { eraseProjectRows(ctx.db, projectPath, ctx.kv); },
    // A masked copy of CodeWorks' own event record, made again from it: nothing of the project's own to take away.
    exportProject: () => [],
  }],
};
