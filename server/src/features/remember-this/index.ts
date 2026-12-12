import fs from 'node:fs';
import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';

/**
 * Remember this. A "Said more than once" block in Rules & memory: short proposed rules from the corrections the owner typed
 * more than once to a project's sessions ("Not yet:" notes and lines that start like a correction), each with its evidence and quotes.
 * It only suggests: Add to CLAUDE.md puts the line in the editor (unsaved), Add to memory fills the existing memory form, Not a rule
 * is remembered in CodeWorks' database. Read from CodeWorks' own transcript index for the one project, masked, person-only, with no
 * AI call. Folder: service.ts (the finding, pure), collect.ts (the reading), routes.ts.
 */
export const feature: ServerFeature = {
  id: 'remember-this',
  title: 'Remember this',
  description: 'Suggests rules from the corrections you typed more than once to a project\'s sessions, each with its quotes, for you to add or dismiss.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 50,
  routes,
  stores: [{
    name: 'Remember this: the word sets of the proposals you said "Not a rule" to, per project',
    where: 'kv',
    perProject: true,
    eraseProject: (ctx, given) => {
      let project = given;
      try { project = fs.realpathSync(given); } catch { /* as given */ }
      const all = ctx.kv.get<Record<string, string[][]>>('feature:remember-this:dismissed', {});
      if (project in all) { delete all[project]; ctx.kv.set('feature:remember-this:dismissed', all); }
    },
    exportProject: () => [],
  }],
};
