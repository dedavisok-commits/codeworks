import fs from 'node:fs';
import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';
import { readRecords, writeRecords } from './store.js';

/**
 * Rule to guard, the Safety group. In Rules & memory each rule of a project's CLAUDE.md (a "## " section or a top-level
 * bullet) gets a mark, Advice (text only), Dry run or Enforced, and a "Make this a guard" card: a kind (block commands holding
 * certain words, block editing or reading files matching a path, or stop and ask first), example calls that must be refused and that
 * must pass, Run tests (on the installed copy, plus the known ways round it), Dry run and Enforce. The guard is one shipped script
 * (guard/rule-guard.mjs) plus a data file; the drafter writes no code and uses no AI. It reads names only and says so on every rule.
 * Folder: spec.ts (the guard installer spec), rules.ts (the rule list), store.ts (drafts, the data files, hits), tester.ts, routes.ts.
 */
export const feature: ServerFeature = {
  id: 'rule-guard',
  title: 'Rule to guard',
  description: 'Lets you turn a rule in a project\'s CLAUDE.md into a guard that refuses matching shell commands or file edits, tried first as a dry run.',
  group: 'safety',
  edition: 'both',
  defaultOn: { home: false, clean: true },
  idea: 51,
  routes,
  stores: [{
    name: 'Rule to guard: the guards you drafted (words, examples, mode) and how often they fired, in CodeWorks\' data folder',
    where: 'files',
    perProject: true,
    eraseProject: (_ctx, given) => {
      let project = given;
      try { project = fs.realpathSync(given); } catch { /* as given */ }
      const rec = readRecords();
      const guards = rec.guards.filter((g) => g.project !== project);
      if (guards.length !== rec.guards.length) writeRecords({ version: 1, guards });
    },
    exportProject: () => [],
  }],
};
