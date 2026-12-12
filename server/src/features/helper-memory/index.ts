import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';
import { pruneHeld } from './service.js';

/**
 * Helper memory. A block in Rules & memory that lists the private note folders helpers keep (.claude/agent-memory,
 * .claude/agent-memory-local, ~/.claude/agent-memory): reach, files, size, when last changed, whether MEMORY.md is longer than
 * Claude loads, and the notes (masked). Clear moves a folder to a holding area kept 30 days, only on the person's press, only for
 * the listing they were shown. No service, tables or settings; the only data kept is the holding area (files), pruned hourly.
 */
export const feature: ServerFeature = {
  id: 'helper-memory',
  title: 'Helper memory',
  description: 'Shows in Rules & memory the private notes helpers keep between sessions, with a button that moves a folder of them aside.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 52,
  routes,
  stores: [{
    name: 'Helper memory: folders moved aside by Clear, kept 30 days in CodeWorks\' data folder',
    where: 'files',
    perProject: true,
    prune: (_ctx, now) => pruneHeld(now),
    eraseProject: (_ctx, project) => { pruneHeld(Date.now(), project); },
    exportProject: () => [],
  }],
};
