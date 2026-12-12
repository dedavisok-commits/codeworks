import type { ServerFeature } from '../types.js';
import connectorRecipeRoutes from './routes.js';

/**
 * Connector recipes (Add-ons): a short checked list of ready-made connectors in the Control page's Add
 * connector dialog, each with its safe settings, what it can still do, what leaves the computer and its cost line. The
 * list is fixed in recipes.ts; the add itself still goes through the existing preview and Apply. Web side:
 * web/src/features/connector-recipes/. Help: web/src/help/topics/connector-recipes.md.
 */
export const feature: ServerFeature = {
  id: 'connector-recipes',
  title: 'Connector recipes',
  description: 'Adds a short checked list of ready-made connectors (Context7, GitHub read only, Sentry) to the Add connector form on the Control page.',
  group: 'add',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 64,
  routes: (app, ctx) => connectorRecipeRoutes(app, ctx),
  stores: [],
};
