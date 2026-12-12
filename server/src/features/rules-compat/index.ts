import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';

/**
 * Rules-file compatibility (first half). In Rules & memory: the project's AGENTS.md read only, which file Claude Code will
 * load by default, a warning before a new CLAUDE.md would hide AGENTS.md, and a button that adds the @AGENTS.md import line to the
 * editor text (saved only when the person presses Save). No service, tables or settings.
 */
export const feature: ServerFeature = {
  id: 'rules-compat',
  title: 'AGENTS.md in Rules & memory',
  description: 'Shows the project\'s AGENTS.md in Rules & memory, says which rules file Claude will really read, and offers the line that makes it read both.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 53,
  routes,
  stores: [],
};
