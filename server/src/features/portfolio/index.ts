import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';
import { portfolioSettings, type PortfolioSettings } from './settings.js';

/**
 * The Portfolio board: a card on Home with one row per project: phase, open steps and Plan-board cards, last commit, new
 * tokens this week, and a "gone quiet" flag. It reads each project's plain plan files and git through what CodeWorks already keeps,
 * so those files stay the truth and nothing is stored. Folder: service.ts (the rows), routes.ts, settings.ts (quiet after N days).
 * Web: web/src/features/portfolio/.
 */
export const feature: ServerFeature<PortfolioSettings> = {
  id: 'portfolio',
  title: 'Portfolio board',
  description: 'Adds a board to Home with one row per project: phase, open items, last commit, tokens used this week and a flag for projects that have gone quiet.',
  group: 'sess',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 32,
  settings: portfolioSettings,
  routes,
  // Nothing is stored: every row is read from the projects' own files, git and the usage record when asked.
  stores: [],
};
