import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';
import { startWeekly } from './service.js';
import { eraseProjectState, loadState } from './store.js';

/**
 * Dependency updates, "one dependency at a time". Checks what a project's package lists say is out of date, a row per
 * package, and lines up the update as two jobs in a session the person chooses: a plan first, then, only after the person types go,
 * the one update. CodeWorks never installs or fetches a package and runs no package tool; it reads the lists and asks the public
 * registries by name (the New-package check's reader). Folder: scan.ts (the lists), check.ts (the lookups), store.ts (kept in
 * CodeWorks' database), text.ts (the two messages), routes.ts (owner-only), service.ts (the weekly look at watched projects).
 *
 * `settings` is empty on purpose: it only makes Settings draw this feature's card.
 */
export const feature: ServerFeature<Record<string, never>> = {
  id: 'dep-updates',
  title: 'Dependency updates',
  description: 'Lists outdated packages in a project, one row each, and lines up each update as a plan first and then one update you approve by typing go.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 90,
  settings: { defaults: {}, parse: () => ({}) },
  routes,
  service: (ctx) => startWeekly(ctx),
  stores: [{
    name: 'Outdated-package lists',
    where: 'kv',
    perProject: true,
    eraseProject(ctx, projectPath) { eraseProjectState(ctx, projectPath); },
    exportProject(ctx, projectPath) {
      const p = loadState(ctx).projects[projectPath];
      return p ? [{ path: 'dep-updates.json', data: JSON.stringify(p, null, 2) }] : [];
    },
  }],
};
