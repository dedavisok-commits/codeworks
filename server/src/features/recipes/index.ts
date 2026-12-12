import type { ServerFeature, FeatureStore } from '../types.js';
import { sweepScratch } from './store.js';

/**
 * Project recipes (Engineering): save a project's setup (folder layout, CLAUDE.md, Plan cards, skills, window
 * layout) as a starter, and pick it in New project. Stored in CodeWorks' own data folder (store.ts); every recipe is tested
 * (check.ts) and shown amber when old or red when its test fails. Other features that start a project from files (a
 * course kit, reset to starter) build on the same folder format.
 */
const stores: FeatureStore[] = [{
  name: 'Saved recipes', where: 'files', perProject: false,
  whyNotPerProject: 'A recipe is a copy kept on purpose, apart from the project it was made from; deleting that project leaves it.',
}];

export const feature: ServerFeature = {
  id: 'recipes',
  title: 'Project recipes',
  description: 'Save a project\'s setup as a starter, and start new projects from it.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 85,
  stores,
  // Imported when asked for, so loading this module stays light (the loader holds a feature's import to 5 s).
  async routes(app, ctx) { await (await import('./routes.js')).recipeRoutes(app, ctx); },
  service() {
    sweepScratch();
    // Find out once, in the background, whether the sandbox and its overall cap work here, so no request waits for it.
    void import('./commandRunner.js').then((m) => m.checkSandbox(), () => undefined);
    return () => undefined;
  },
  async newProject(input, ctx) { return (await import('./apply.js')).newProjectFromRecipe(input, ctx); },
};
