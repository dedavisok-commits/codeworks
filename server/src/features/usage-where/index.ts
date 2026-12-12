import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';

/**
 * Where the usage went. A ranked list per session of what is using room: long rules, connectors and plugins never or
 * rarely used here, the cache going cold after breaks, and turns the session started itself. Each row has a sentence, a share, how
 * far back it looks and a fix whose command is shown first and never run by CodeWorks. Advisory and approximate, tokens and shares only
 * (no prices). It starts no Claude run of its own except the plugin list Tools & connectors already asks for, and stores nothing.
 * Folder: rows.ts (the checkers), service.ts (gathers the figures), routes.ts. Web: web/src/features/usage-where/.
 */
export const feature: ServerFeature = {
  id: 'usage-where',
  title: 'Where the usage went',
  description: 'Shows, per session, what is using room (long rules, connectors and plugins never used, cache that went cold, turns it started itself), with a fix for each.',
  group: 'sess',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 26,
  routes,
  stores: [],
};
