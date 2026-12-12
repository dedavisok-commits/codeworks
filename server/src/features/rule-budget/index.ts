import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';

/**
 * Rule budget and project health check. A Budget block in Rules & memory: every instruction file Claude Code loads for
 * the project with its lines, size and about-tokens, what falls past the memory index's cut-off, lines that appear twice, and
 * backticked paths or npm scripts that are not in the project. A list, not a grade; nothing is changed. Computed on request from
 * files on disk, so it has no service, tables or settings. budget.ts holds the reading and the checks, routes.ts the one route.
 */
export const feature: ServerFeature = {
  id: 'rule-budget',
  title: 'Rule budget',
  description: 'Shows in Rules & memory what the instruction files cost per request, what falls past the memory cut-off, repeated lines and lines naming missing files.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 48,
  routes,
  stores: [],
};
